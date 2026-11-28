"""Vouch jury keychain for LiberHack Ed. 2 (Burgas).

Parametric millimetre-scale tag with a scannable QR code, one filament change.
Front: logo + wordmark + QR (dark relief). Back: engraved event name.
Adapted from the team's earlier SafeRoute keychain generator.

Run from any directory:
    python3 generate.py      # writes exports/, renders/, verification.json
    python3 test_scan.py     # decodes the renders and checks the meshes
"""
from pathlib import Path
import json, math, zipfile
import xml.etree.ElementTree as ET
import numpy as np
import qrcode
import trimesh as tm
from shapely.geometry import Polygon, Point, MultiPolygon
from shapely.ops import unary_union
from shapely.affinity import scale as scale_shape, translate
from PIL import Image, ImageDraw

# ---- Parameters -------------------------------------------------------------
URL = 'https://passport.stampr.eu/q/demo'   # exact team link; path is case-sensitive -> byte mode, v3-M
QR_VERSION = 3
WORD = 'Vouch'                        # front wordmark
BACK_WORD = 'LiberHack'               # engraved on the back
BACK_SUB = 'Ed. 2'                     # second engraved line ('' to omit)
LOGO_SVG = Path(__file__).resolve().parent / 'brand' / 'vouch-logo-stacked-1color.svg'
                                       # stacked logo (mark above wordmark), re-laid out side by side;
                                       # None = black-ball mark + WORD in the bundled font
MARK_H = 9.7                           # logo mark height, mm
LOCK_X0, LOCK_W = 3.0, 25.0            # side-by-side fallback lockup (black-ball mark + WORD)
LOGO_BOTTOM = 39.0                     # logo sits this high above the bed origin, just above the QR quiet zone
FONT = str(Path(__file__).resolve().parent / 'fonts' / 'DejaVuSans-Bold.ttf')  # bundled: Latin + Cyrillic
WIDTH, LENGTH = 40.0, 59.0          # 59 mm tall so the stacked logo fits above the QR
BASE = 2.6
MODULE = 1.0
RELIEF_MIN, RELIEF_MAX, STEP = .4, .8, .2
LIGHT, DARK = '#f4f7fa', '#070b10'
NAVY = '#172b46'
HOLE_DIAMETER = 4.2
HOLE_X, HOLE_Y = WIDTH-6.5, LENGTH-5.5
FRONT_LOCKUP_WIDTH = 24.0
BALL_D = 5.6                          # the "black ball" mark
BORDER_WIDTH, BORDER_INSET = .8, .4
QUIET = 4
MIN_STROKE = .6
OUT = Path(__file__).resolve().parent
EXPORT = OUT / 'exports'
RENDERS = OUT / 'renders'


def extrude(poly, height, z=0):
    parts = list(poly.geoms) if hasattr(poly, 'geoms') else [poly]
    meshes = []
    for p in parts:
        m = tm.creation.extrude_polygon(p, height, engine='earcut')
        m.apply_translation([0, 0, z])
        meshes.append(m)
    return tm.util.concatenate(meshes)


def make_qr():
    qr = qrcode.QRCode(version=QR_VERSION, error_correction=qrcode.constants.ERROR_CORRECT_M,
                       box_size=1, border=0)
    qr.add_data(qrcode.util.QRData(URL, mode=qrcode.util.MODE_8BIT_BYTE), optimize=0)
    qr.make(fit=False)
    assert qr.version == QR_VERSION and qr.error_correction == qrcode.constants.ERROR_CORRECT_M
    assert len(qr.data_list) == 1
    return qr


def text_shape(text, size=10):
    from matplotlib.textpath import TextPath
    from matplotlib.font_manager import FontProperties
    path = TextPath((0, 0), text, size=size, prop=FontProperties(fname=FONT))
    shape = Polygon()
    for pts in path.to_polygons():
        if len(pts) >= 3:
            shape = shape.symmetric_difference(Polygon(pts))
    return shape.buffer(0)


def fit_width(shape, width, cx, cy, mirror=False):
    b = shape.bounds
    f = width/(b[2]-b[0])
    s = scale_shape(shape, xfact=-f if mirror else f, yfact=f, origin=(0, 0))
    b = s.bounds
    return translate(s, xoff=cx-(b[0]+b[2])/2, yoff=cy-(b[1]+b[3])/2), f


def glyph_count(shape):
    return len(shape.geoms) if isinstance(shape, MultiPolygon) else 1


def assert_min_stroke(shape, name):
    # Every glyph must survive an inward offset of half the minimum stroke.
    eroded = shape.buffer(-MIN_STROKE/2 + .01)
    assert glyph_count(eroded) >= glyph_count(shape), f'{name}: stroke below {MIN_STROKE} mm'


def ball_mark(cx, cy, d, mirror=False):
    # Solid ball with a small light highlight, reads as a sphere at keychain size.
    hx = -1 if mirror else 1
    ball = Point(cx, cy).buffer(d/2, quad_segs=32)
    glint = Point(cx - hx*d*.2, cy + d*.2).buffer(d*.13, quad_segs=16)
    return ball.difference(glint)


def svg_logo_parts(path):
    """Return (mark, wordmark) from a stacked single-colour SVG.

    Filled paths only; holes come from even-odd combination of subpaths; transforms are
    applied by svgpathtools. Paths are split into the upper block (mark) and the lower
    block (wordmark) at the largest vertical gap. SVG y points down, so y is negated.
    """
    from svgpathtools import Document, Line
    shapes = []
    for p in Document(str(path)).paths():
        shape = Polygon()
        for sub in p.continuous_subpaths():
            pts = []
            for seg in sub:
                k = 1 if isinstance(seg, Line) else 12
                pts.extend(seg.point(t) for t in np.linspace(0, 1, k, endpoint=False))
            if len(pts) >= 3:
                shape = shape.symmetric_difference(Polygon([(z.real, -z.imag) for z in pts]).buffer(0))
        if not shape.is_empty:
            shapes.append(shape.buffer(0))
    assert len(shapes) >= 2, 'expected a mark and a wordmark'
    shapes.sort(key=lambda g: -g.bounds[3])           # top first
    best, cut = -1, 1
    for i in range(1, len(shapes)):
        gap = min(g.bounds[1] for g in shapes[:i]) - max(g.bounds[3] for g in shapes[i:])
        if gap > best:
            best, cut = gap, i
    assert best > 0, 'mark and wordmark overlap vertically; cannot split stacked logo'
    return unary_union(shapes[:cut]), unary_union(shapes[cut:])


def open_tracking(shape, gap, width):
    """Spread glyphs apart just enough that every neighbour gap is >= gap (mm), keeping
    the total width <= width. Tightly kerned brand letters would otherwise fuse when printed."""
    for _ in range(8):
        glyphs = sorted(shape.geoms, key=lambda g: g.bounds[0])
        placed, shift = [glyphs[0]], 0.
        for g in glyphs[1:]:
            g = translate(g, xoff=shift)                 # carry earlier shifts
            extra = max(0., gap + .02 - unary_union(placed).distance(g))
            shift += extra
            placed.append(translate(g, xoff=extra))
        shape = unary_union(placed)
        b = shape.bounds
        if b[2]-b[0] <= width + 1e-6:
            return shape
        shape = scale_shape(shape, xfact=width/(b[2]-b[0]), yfact=width/(b[2]-b[0]), origin=(b[0], (b[1]+b[3])/2))
    return shape


def fit_height(shape, height, x_left, cy):
    b = shape.bounds
    f = height/(b[3]-b[1])
    s = scale_shape(shape, xfact=f, yfact=f, origin=(0, 0))
    b = s.bounds
    return translate(s, xoff=x_left-b[0], yoff=cy-(b[1]+b[3])/2)


def assert_min_gap(shape, name, gap=MIN_STROKE):
    # Light gaps between dark parts must stay open: dilating by half the gap must not
    # merge parts or close holes.
    grown = shape.buffer(gap/2 - .01)
    holes = lambda g: sum(len(p.interiors) for p in (g.geoms if isinstance(g, MultiPolygon) else [g]))
    assert glyph_count(grown) == glyph_count(shape), f'{name}: parts closer than {gap} mm'
    assert holes(grown) == holes(shape), f'{name}: a counter or cut-out narrower than {gap} mm'


def make():
    qr = make_qr()
    matrix = np.array(qr.get_matrix(), dtype=bool)
    n = len(matrix)
    assert n == 17+4*QR_VERSION
    outline = Polygon([(0, 0), (WIDTH, 0), (WIDTH, LENGTH-4), (WIDTH-4, LENGTH), (0, LENGTH)])
    outline = outline.buffer(-1).buffer(1, quad_segs=6)
    hole = Point(HOLE_X, HOLE_Y).buffer(HOLE_DIAMETER/2, quad_segs=16)
    assert outline.exterior.distance(hole) >= 2.5
    body = extrude(outline.difference(hole), BASE)

    # ---- Back engraving (mirrored so it reads from behind) ----
    back_word, _ = fit_width(text_shape(BACK_WORD), 32.0, WIDTH/2, LENGTH/2+3.5, mirror=True)
    assert_min_stroke(back_word, 'back wordmark')
    parts = [back_word]
    if BACK_SUB:
        sub, _ = fit_width(text_shape(BACK_SUB), 13.0, WIDTH/2, LENGTH/2-5.0, mirror=True)
        assert_min_stroke(sub, 'back second line')
        parts.append(sub)
    engraving = unary_union(parts)
    assert engraving.distance(hole) >= 2 and outline.exterior.distance(engraving) >= 2
    body = tm.boolean.difference([body, extrude(engraving, .5, -.1)], engine='manifold')

    # ---- Front lockup: ball mark above the wordmark ----
    ROW_Y = 43.7
    GAP = 1.6
    if LOGO_SVG:
        # Stacked exactly as in the brand file (mark above wordmark, same proportions),
        # scaled so the mark is MARK_H tall. Only the letter gaps are opened for printing.
        logo_mark, logo_word = svg_logo_parts(LOGO_SVG)
        mb = logo_mark.bounds
        f = MARK_H/(mb[3]-mb[1])
        mark = scale_shape(logo_mark, xfact=f, yfact=f, origin=(0, 0))
        word = scale_shape(logo_word, xfact=f, yfact=f, origin=(0, 0))
        wb = word.bounds
        cx = (wb[0]+wb[2])/2
        word = open_tracking(word, MIN_STROKE, (wb[2]-wb[0])*1.15)
        nb = word.bounds
        word = translate(word, xoff=cx-(nb[0]+nb[2])/2)
        group = unary_union([mark, word]).bounds
        dx, dy = WIDTH/2-(group[0]+group[2])/2, LOGO_BOTTOM-group[1]
        mark, word = translate(mark, dx, dy), translate(word, dx, dy)
        assert_min_stroke(mark, 'logo mark'); assert_min_gap(mark, 'logo mark')
    else:
        word_w = FRONT_LOCKUP_WIDTH - BALL_D - GAP
        word, _ = fit_width(text_shape(WORD), word_w, LOCK_X0+BALL_D+GAP+word_w/2, ROW_Y)
        mark = ball_mark(LOCK_X0+BALL_D/2, ROW_Y, BALL_D)
    assert_min_stroke(word, 'front wordmark'); assert_min_gap(word, 'front wordmark')
    front_brand = unary_union([word, mark])
    assert word.distance(mark) >= .6

    x0 = (WIDTH-n*MODULE)/2
    y0 = 1.5+QUIET*MODULE
    modules, heights = [], []
    height_grid = np.zeros(matrix.shape)
    for row, col in zip(*np.where(matrix)):
        h = RELIEF_MIN+STEP*((int(row)+int(col)) % 3)
        x, y = x0+col*MODULE, y0+(n-1-row)*MODULE
        c, s = .015, MODULE
        poly = Polygon([(x+c, y), (x+s-c, y), (x+s, y+c), (x+s, y+s-c),
                        (x+s-c, y+s), (x+c, y+s), (x, y+s-c), (x, y+c)])
        modules.append(extrude(poly, h, BASE))
        heights.append(float(h)); height_grid[row, col] = h
    for dr, dc in [(1, 0), (0, 1)]:
        pairs = matrix[:n-dr or None, :n-dc or None] & matrix[dr:, dc:]
        delta = np.abs(height_grid[:n-dr or None, :n-dc or None]-height_grid[dr:, dc:])
        assert np.all(delta[pairs] >= STEP-1e-8)
    frame = outline.buffer(-BORDER_INSET).difference(outline.buffer(-BORDER_INSET-BORDER_WIDTH))
    quiet_box = Polygon([(x0-QUIET, y0-QUIET), (x0+n+QUIET, y0-QUIET),
                         (x0+n+QUIET, y0+n+QUIET), (x0-QUIET, y0+n+QUIET)])
    assert frame.distance(quiet_box) >= .25
    assert frame.distance(hole) >= 2 and quiet_box.distance(hole) >= 2
    assert front_brand.distance(hole) >= 2
    assert front_brand.distance(quiet_box) > .25
    assert front_brand.distance(frame) > .2
    modules.extend([extrude(frame, RELIEF_MIN, BASE), extrude(front_brand, RELIEF_MIN, BASE)])
    dark = tm.boolean.union(modules, engine='manifold')
    full = tm.boolean.union([body, dark], engine='manifold')
    return body, dark, full, matrix, heights, outline.exterior.distance(hole), engraving


def render(meshes, path, view='front', grazing=False, scale=None):
    # Orthographic triangle renderer uses exported geometry, including variable tops.
    if view == 'back':
        rot = tm.transformations.rotation_matrix(math.radians(6),[1,0,0])[:3,:3] @ np.diag([-1.,1.,-1.])
    elif view in ('angle','close'):
        rot = tm.transformations.rotation_matrix(math.radians(32),[1,0,0])[:3,:3] @ tm.transformations.rotation_matrix(math.radians(-25),[0,1,0])[:3,:3]
    else:
        rot = tm.transformations.rotation_matrix(math.radians(6),[1,0,0])[:3,:3]
    vertices = np.concatenate([m.vertices @ rot.T for m,c in meshes])
    lo,hi = vertices[:,:2].min(0),vertices[:,:2].max(0)
    scale=scale or 1552/max(hi-lo)
    size = np.ceil((hi-lo)*scale+48).astype(int)
    im = Image.new('RGB',tuple(size),'#d5dce1'); draw = ImageDraw.Draw(im)
    lamp = np.array([.98,-.1,.15] if grazing else [-.3,.3,.91]); lamp /= np.linalg.norm(lamp)
    # Per-pixel depth avoids large base triangles painting over relief.
    yy,xx=np.indices((size[1],size[0]))
    checker=((xx//32+yy//32)%2)*26+196
    pixels=np.repeat(checker[:,:,None],3,axis=2).astype(np.uint8)
    depth=np.full((size[1],size[0]),-np.inf)
    for mesh,color in meshes:
        verts=mesh.vertices@rot.T
        rgb=np.array(tuple(bytes.fromhex(color[1:])))
        for tri,normal in zip(verts[mesh.faces],mesh.face_normals@rot.T):
            if normal[2] <= 1e-5: continue
            xy=(tri[:,:2]-lo)*scale+24
            xy[:,1]=size[1]-xy[:,1]
            xmin,ymin=np.maximum(0,np.floor(xy.min(0)).astype(int))
            xmax,ymax=np.minimum(size-1,np.ceil(xy.max(0)).astype(int))
            xx,yy=np.meshgrid(np.arange(xmin,xmax+1)+.5,np.arange(ymin,ymax+1)+.5)
            a,b,c=xy
            den=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1])
            if abs(den)<1e-9: continue
            u=((b[1]-c[1])*(xx-c[0])+(c[0]-b[0])*(yy-c[1]))/den
            v=((c[1]-a[1])*(xx-c[0])+(a[0]-c[0])*(yy-c[1]))/den
            w=1-u-v
            zz=u*tri[0,2]+v*tri[1,2]+w*tri[2,2]
            region=depth[ymin:ymax+1,xmin:xmax+1]
            mask=(u>=-1e-8)&(v>=-1e-8)&(w>=-1e-8)&(zz>region)
            shade=.45+.55*max(0,np.dot(normal,lamp))
            # A broad studio reflection gives dark sidewalls readable edge highlights.
            spec=.055*max(0,np.dot(normal,np.array([.6,-.5,.62])))**6
            colour=np.clip(rgb*shade+255*spec,0,255)
            if view=='back' and tri[:,2].mean()<-.1: colour*=.68
            pixels[ymin:ymax+1,xmin:xmax+1][mask]=colour.astype(np.uint8)
            region[mask]=zz[mask]
    # Screen-space contact shading reveals steps without inventing geometry.
    from scipy.ndimage import gaussian_filter, maximum_filter
    finite=np.isfinite(depth)
    safe=np.where(finite,depth,0)
    local=maximum_filter(safe,size=9)
    occlusion=np.clip((local-safe)*.24,0,.35)*finite
    pixels=np.clip(pixels*(1-gaussian_filter(occlusion,1.3)[:,:,None]),0,255).astype(np.uint8)
    im=Image.fromarray(pixels)
    if view=='close':
        w,h=im.size; im=im.crop((int(w*.2),int(h*.35),int(w*.7),int(h*.75))).resize((1600,1280),Image.Resampling.LANCZOS)
    im.quantize(colors=96).save(path,optimize=True)
    return im


def three_mf(body,dark,plate=False):
    ns='http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
    root=ET.Element('model',{'unit':'millimeter','xml:lang':'en-US','xmlns':ns})
    resources=ET.SubElement(root,'resources')
    mats=ET.SubElement(resources,'basematerials',{'id':'1'})
    for name,color in [('Light body',LIGHT),('Dark relief',DARK)]:
        ET.SubElement(mats,'base',{'name':name,'displaycolor':color.upper()+'FF'})
    for i,m in enumerate([body,dark]):
        obj=ET.SubElement(resources,'object',{'id':str(i+2),'type':'model','pid':'1','pindex':str(i)})
        mesh=ET.SubElement(obj,'mesh'); vs=ET.SubElement(mesh,'vertices'); ts=ET.SubElement(mesh,'triangles')
        for v in m.vertices: ET.SubElement(vs,'vertex',dict(zip(('x','y','z'),[f'{x:.5f}' for x in v])))
        for f in m.faces: ET.SubElement(ts,'triangle',dict(zip(('v1','v2','v3'),map(str,f))))
    assembly=ET.SubElement(resources,'object',{'id':'4','type':'model'})
    comps=ET.SubElement(assembly,'components')
    for i in [2,3]: ET.SubElement(comps,'component',{'objectid':str(i)})
    build=ET.SubElement(root,'build')
    positions=[(4+(WIDTH+5)*c,5+(LENGTH+5)*r) for r in range(2) for c in range(4)] if plate else [(0,0)]
    for x,y in positions:
        ET.SubElement(build,'item',{'objectid':'4','transform':f'1 0 0 0 1 0 0 0 1 {x} {y} 0'})
    with zipfile.ZipFile(EXPORT/('plate-8.3mf' if plate else 'keychain.3mf'),'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('3D/3dmodel.model',ET.tostring(root))
        z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')




def main():
    EXPORT.mkdir(exist_ok=True); RENDERS.mkdir(exist_ok=True)
    body, dark, full, matrix, heights, ring_wall, engraving = make()
    report = {}
    for name, m in [('body', body), ('dark', dark), ('full', full)]:
        assert m.is_watertight and m.is_winding_consistent and m.volume > 0, name
        m.export(EXPORT/f'{name}.stl')
        report[name] = {'watertight': bool(m.is_watertight), 'volume_mm3': round(m.volume, 2),
                        'bounds_mm': m.bounds.round(3).tolist()}
    three_mf(body, dark)
    three_mf(body, dark, plate=True)
    for view in ['front', 'back', 'angle', 'close']:
        render([(body, LIGHT), (dark, DARK)], RENDERS/f'{view}.png', view)
    render([(body, LIGHT), (dark, DARK)], RENDERS/'grazing.png', grazing=True)
    recess = np.all(np.isclose(body.triangles[:, :, 2], .4, atol=1e-5), axis=1) & (body.face_normals[:, 2] < -.9)
    render([(body.submesh([np.where(~recess)[0]], append=True), LIGHT),
            (body.submesh([np.where(recess)[0]], append=True), DARK), (dark, DARK)],
           RENDERS/'back-paint-infill.png', 'back')
    report.update({'qr_version': QR_VERSION, 'error_correction': 'M', 'qr_mode': 'byte',
                   'qr_payload': URL, 'qr_payload_characters': len(URL), 'modules': 17+4*QR_VERSION,
                   'quiet_zone_modules': QUIET, 'relief_mm': sorted(set(round(h, 3) for h in heights)),
                   'front_word': WORD, 'back_text': [BACK_WORD, BACK_SUB], 'logo_svg': str(LOGO_SVG),
                   'solid_PLA_grams': round(full.volume*.00124, 2),
                   'minimum_ring_wall_mm': round(ring_wall, 3), 'hole_centre_mm': [HOLE_X, HOLE_Y],
                   'colour_change': 'after layer 13 (Z=2.6 mm) at 0.2 mm layers'})
    (OUT/'verification.json').write_text(json.dumps(report, indent=2, ensure_ascii=False)+'\n')
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
