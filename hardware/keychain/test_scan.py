"""Verify saved mesh renders, degraded optical views, and exported solids."""
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
import trimesh
import zxingcpp
from generate import URL, WIDTH, LENGTH, BASE, RELIEF_MAX, HOLE_DIAMETER, HOLE_X, HOLE_Y, make_qr

ROOT = Path(__file__).resolve().parent

def main():
    import qrcode
    qr=make_qr()
    assert qr.version==3 and qr.modules_count==29
    assert qr.error_correction==qrcode.constants.ERROR_CORRECT_M
    assert qr.data_list[0].data.decode('ascii')==URL
    print(f'PASS QR: version 3-M, byte mode, {len(URL)} characters')
    for name in ('front', 'grazing'):
        im = Image.open(ROOT/'renders'/f'{name}.png').convert('RGB')
        native=zxingcpp.read_barcode(im)
        assert native is not None and native.text==URL
        assert native.ec_level=='M' and native.extra['Version']=='3'
        # Roughly 8 pixels/mm, modest oblique camera pose, 0.6-pixel defocus.
        im.thumbnail((400,460))
        w,h=im.size
        angled=im.transform(im.size,Image.Transform.QUAD,
            (0,0, w*.035,h, w*.98,h*.94, w*.94,h*.025),
            resample=Image.Resampling.BICUBIC,fillcolor='white')
        for label,frame in [('straight',im.filter(ImageFilter.GaussianBlur(.6))),('blurred-perspective',angled.filter(ImageFilter.GaussianBlur(.6)))]:
            decoded=zxingcpp.read_barcode(frame)
            assert decoded is not None and decoded.text==URL, (name,label,decoded)
            assert decoded.ec_level=='M' and decoded.extra['Version']=='3'
            if label=='blurred-perspective': frame.save(ROOT/'renders'/f'scan-{name}.png',optimize=True)
            print(f'PASS {name}: {label} -> {decoded.text}')
    for name in ('body','dark','full'):
        m=trimesh.load_mesh(ROOT/'exports'/f'{name}.stl')
        assert m.is_watertight and m.is_winding_consistent and m.volume>0
        assert all(c.volume>0 for c in m.split()), name
        # A vertical ray through the hole must meet no exported triangle.
        xy=m.triangles[:,:,:2]-[HOLE_X,HOLE_Y]
        a,b,c=xy[:,0],xy[:,1],xy[:,2]
        den=(b[:,1]-c[:,1])*(a[:,0]-c[:,0])+(c[:,0]-b[:,0])*(a[:,1]-c[:,1])
        valid=np.abs(den)>1e-9
        u=np.zeros(len(den));v=u.copy()
        u[valid]=((b[:,1]-c[:,1])*(-c[:,0])+(c[:,0]-b[:,0])*(-c[:,1]))[valid]/den[valid]
        v[valid]=((c[:,1]-a[:,1])*(-c[:,0])+(a[:,0]-c[:,0])*(-c[:,1]))[valid]/den[valid]
        assert not np.any(valid&(u>=0)&(v>=0)&(u+v<=1)), 'Blocked through hole'
        if name=='full':
            assert len(m.split())==1
            assert np.allclose(m.extents,[WIDTH,LENGTH,BASE+RELIEF_MAX],atol=.001)
        print(f'PASS {name}: closed, outward oriented shells')
    import zipfile, xml.etree.ElementTree as ET
    ns={'m':'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'}
    for name,count in [('keychain',1),('plate-8',8)]:
        with zipfile.ZipFile(ROOT/'exports'/f'{name}.3mf') as archive:
            root=ET.fromstring(archive.read('3D/3dmodel.model'))
            assert len(root.findall('m:build/m:item',ns))==count
            assert len(root.findall('m:resources/m:object/m:mesh',ns))==2
            assert len(root.findall('m:resources/m:basematerials/m:base',ns))==2
        print(f'PASS {name}: two material meshes, {count} assembled instances')
    for p in (ROOT/'renders').glob('*.png'):
        assert p.stat().st_size<300_000,p
        if not p.name.startswith('scan-'): assert max(Image.open(p).size)>=1590,p
    for p in (ROOT/'exports').iterdir(): assert p.stat().st_size<1_500_000,p

if __name__=='__main__': main()
