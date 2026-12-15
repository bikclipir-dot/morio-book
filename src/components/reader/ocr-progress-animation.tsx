import { useEffect, useRef } from "react";
import lottie from "lottie-web";

export function OcrProgressAnimation() {
  const containerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const animation = lottie.loadAnimation({
      container,
      renderer: "svg",
      loop: true,
      autoplay: true,
      path: "/animations/ocr.json",
    });

    return () => animation.destroy();
  }, []);

  return <span ref={containerRef} className="inline-flex size-4 shrink-0" role="img" aria-label="ocr" />;
}
