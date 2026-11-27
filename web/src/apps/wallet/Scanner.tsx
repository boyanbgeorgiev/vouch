// SPDX-License-Identifier: AGPL-3.0-or-later
// Camera QR scanner (qr-scanner). The text field under it always works, also without a camera.
import QrScanner from "qr-scanner";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";

export function Scanner({ onText, hint }: { onText: (text: string) => boolean; hint: string }) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"starting" | "on" | "off">("starting");
  const handler = useRef(onText);
  handler.current = onText;

  useEffect(() => {
    if (!video.current) return;
    let stopped = false;
    const scanner = new QrScanner(
      video.current,
      (result) => {
        if (!stopped && handler.current(result.data)) {
          stopped = true;
          scanner.stop();
        }
      },
      { preferredCamera: "environment", highlightScanRegion: true, maxScansPerSecond: 5, returnDetailedScanResult: true },
    );
    scanner.start().then(() => setState("on"), () => setState("off"));
    return () => {
      stopped = true;
      scanner.destroy();
    };
  }, []);

  return (
    <div className="scanner">
      <video ref={video} muted playsInline aria-label={hint} />
      <p className="muted" role="status">{state === "off" ? t("scan.nocamera") : hint}</p>
    </div>
  );
}
