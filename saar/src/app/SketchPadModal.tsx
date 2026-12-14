import React, { useEffect, useRef, useState } from 'react';

interface SketchPadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (sketch: { title: string; caption: string; dataUrl: string }) => void;
}

const INK_SWATCHES = [
  { id: 'masi', label: 'Masi Black', color: '#1C1E21' },
  { id: 'agni', label: 'Agni Vermilion', color: '#D8522B' },
  { id: 'rudraksha', label: 'Rudraksha', color: '#5C4033' },
  { id: 'teal', label: 'Deep Teal', color: '#2F6B60' }
];

const CANVAS_BG = '#FAF8F3';

export const SketchPadModal: React.FC<SketchPadModalProps> = ({
  isOpen,
  onClose,
  onSave
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const historyRef = useRef<string[]>([]);

  const [title, setTitle] = useState<string>('');
  const [caption, setCaption] = useState<string>('');
  const [inkColor, setInkColor] = useState<string>(INK_SWATCHES[0].color);
  const [lineWidth, setLineWidth] = useState<number>(3);
  const [isEraser, setIsEraser] = useState<boolean>(false);
  const [strokeCount, setStrokeCount] = useState<number>(0);

  const resetCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    historyRef.current = [canvas.toDataURL('image/png')];
    setStrokeCount(0);
  };

  useEffect(() => {
    if (!isOpen) return;
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setTitle(`Sketch · ${stamp}`);
    setCaption('');
    setIsEraser(false);
    setInkColor(INK_SWATCHES[0].color);
    setLineWidth(3);
    const timer = window.setTimeout(() => resetCanvas(), 20);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  if (!isOpen) return null;

  const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const pt = getCanvasCoords(e);
    lastPointRef.current = pt;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, (isEraser ? lineWidth * 3 : lineWidth) / 2, 0, Math.PI * 2);
    ctx.fillStyle = isEraser ? CANVAS_BG : inkColor;
    ctx.fill();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const pt = getCanvasCoords(e);
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = isEraser ? CANVAS_BG : inkColor;
    ctx.lineWidth = isEraser ? lineWidth * 3.5 : lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    lastPointRef.current = pt;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    lastPointRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      historyRef.current.push(canvas.toDataURL('image/png'));
      if (historyRef.current.length > 25) {
        historyRef.current.shift();
      }
      setStrokeCount((c) => c + 1);
    }
  };

  const handleUndo = () => {
    if (historyRef.current.length <= 1) return;
    historyRef.current.pop();
    const prevUrl = historyRef.current[historyRef.current.length - 1];
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !prevUrl) return;
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = prevUrl;
    setStrokeCount((c) => Math.max(0, c - 1));
  };

  const handleSave = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    onSave({
      title: title.trim() || `Sketch · ${new Date().toLocaleDateString()}`,
      caption: caption.trim(),
      dataUrl
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Manthan Sketch Pad"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(28, 30, 33, 0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
        zIndex: 1100
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 720,
          maxHeight: '94vh',
          overflowY: 'auto',
          background: 'var(--paper-bg)',
          border: '1px solid var(--deck-border)',
          borderRadius: 12,
          padding: 16,
          display: 'grid',
          gap: 10,
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.28)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap'
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 22 }}>
              Manthan Sketch Pad
            </h3>
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 9.5,
                color: 'var(--ink-muted)',
                letterSpacing: '0.06em'
              }}
            >
              APPLE PENCIL · TOUCH · MOUSE — SAVES TO MANTHAN SOURCES
            </div>
          </div>
          <button type="button" className="saar-btn saar-btn-sm saar-btn-ghost" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <input
            type="text"
            className="saar-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Sketch title"
          />
          <input
            type="text"
            className="saar-input"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Optional diagram notes (for AI synthesis)"
          />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            padding: '6px 10px',
            borderRadius: 8,
            background: 'var(--chassis-bg)',
            border: '1px solid var(--paper-border)'
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {INK_SWATCHES.map((sw) => (
              <button
                key={sw.id}
                type="button"
                onClick={() => {
                  setIsEraser(false);
                  setInkColor(sw.color);
                }}
                title={sw.label}
                aria-label={sw.label}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: '50%',
                  background: sw.color,
                  border:
                    !isEraser && inkColor === sw.color
                      ? '2.5px solid var(--agni-vermilion)'
                      : '1.5px solid rgba(28,30,33,0.28)',
                  cursor: 'pointer',
                  padding: 0
                }}
              />
            ))}
            <button
              type="button"
              className={`saar-btn saar-btn-sm ${isEraser ? 'saar-btn-terracotta' : ''}`}
              onClick={() => setIsEraser((v) => !v)}
            >
              Eraser
            </button>
            <select
              className="saar-inline-select"
              value={lineWidth}
              onChange={(e) => setLineWidth(Number(e.target.value))}
              aria-label="Stroke width"
            >
              <option value={2}>Fine</option>
              <option value={3}>Medium</option>
              <option value={6}>Bold</option>
            </select>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="saar-btn saar-btn-sm"
              disabled={historyRef.current.length <= 1}
              onClick={handleUndo}
            >
              Undo
            </button>
            <button type="button" className="saar-btn saar-btn-sm" onClick={resetCanvas}>
              Clear
            </button>
          </div>
        </div>

        <div
          style={{
            borderRadius: 8,
            overflow: 'hidden',
            border: '1px solid var(--deck-border)',
            background: CANVAS_BG
          }}
        >
          <canvas
            ref={canvasRef}
            width={960}
            height={540}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{
              width: '100%',
              height: 'auto',
              display: 'block',
              touchAction: 'none',
              cursor: isEraser ? 'cell' : 'crosshair'
            }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="saar-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="saar-btn saar-btn-terracotta"
            disabled={strokeCount === 0 && !caption.trim()}
            onClick={handleSave}
          >
            Save Sketch to Manthan
          </button>
        </div>
      </div>
    </div>
  );
};
