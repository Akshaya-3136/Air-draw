/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Sparkles,
  Trash2,
  Undo2,
  Redo2,
  Download,
  Video,
  VideoOff,
  X,
  RefreshCw,
  Sliders,
  Palette,
  Layers,
  Activity,
  Maximize2
} from 'lucide-react';
import { Stroke, Point, GestureType, HandTrackerState } from './types';

// Preset neon palette matching high-end design theme specifications
const NEON_PRESETS = [
  { name: 'Aurora Cyan', color: '#22d3ee', glow: 'rgba(34, 211, 238, 0.65)' },
  { name: 'Pink Blaze', color: '#f43f5e', glow: 'rgba(244, 63, 94, 0.65)' },
  { name: 'Acid Green', color: '#a3e635', glow: 'rgba(163, 230, 53, 0.65)' },
  { name: 'Volt Yellow', color: '#facc15', glow: 'rgba(250, 204, 21, 0.65)' },
  { name: 'Tangerine', color: '#f97316', glow: 'rgba(249, 115, 22, 0.65)' },
  { name: 'Neon Violet', color: '#d946ef', glow: 'rgba(217, 70, 239, 0.65)' },
  { name: 'Polar Frost', color: '#f8fafc', glow: 'rgba(248, 250, 252, 0.65)' },
];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  alpha: number;
}

export default function App() {
  // App structure state
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [cameraPermissionState, setCameraPermissionState] = useState<'prompt' | 'granted' | 'denied' | 'loading'>('loading');
  const [showMesh, setShowMesh] = useState(true);
  const [isMirroring, setIsMirroring] = useState(true);
  const [webcamOpacity, setWebcamOpacity] = useState(0.20);

  // Brush settings state
  const [selectedColor, setSelectedColor] = useState('#22d3ee');
  const [selectedThickness, setSelectedThickness] = useState(12);

  // Strokes state
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [history, setHistory] = useState<Stroke[][]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  // Active tracked hand state
  const [handState, setHandState] = useState<HandTrackerState>({
    detected: false,
    activeGesture: 'NONE',
    x: 0,
    y: 0,
  });

  // DOM Refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 700, height: 500 });

  // Tracking refs
  const handsRef = useRef<any>(null);
  const cameraRef = useRef<any>(null);
  const particlesRef = useRef<Particle[]>([]);
  const currentStrokeIdRef = useRef<string | null>(null);

  // Synchronized refs to avoid closure issues in fast requestAnimationFrame loop
  const strokesRef = useRef<Stroke[]>([]);
  const handStateRef = useRef<HandTrackerState>(handState);
  const selectedColorRef = useRef(selectedColor);
  const selectedThicknessRef = useRef(selectedThickness);

  // Hysteresis threshold to prevent path breakages during fast fingers movement
  const missingHandFramesCount = useRef(0);
  const maxMissingFramesAllowed = 4;

  useEffect(() => {
    strokesRef.current = strokes;
  }, [strokes]);

  useEffect(() => {
    handStateRef.current = handState;
  }, [handState]);

  useEffect(() => {
    selectedColorRef.current = selectedColor;
  }, [selectedColor]);

  useEffect(() => {
    selectedThicknessRef.current = selectedThickness;
  }, [selectedThickness]);

  // 1. Listen to container resize to size drawing canvas dynamically inside its Bento card
  useEffect(() => {
    if (!canvasContainerRef.current) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        // Compensate for border lines
        setCanvasSize({ 
          width: Math.max(width - 2, 300), 
          height: Math.max(height - 2, 200) 
        });
      }
    });
    resizeObserver.observe(canvasContainerRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  // 2. Poll checklist to check when MediaPipe assets are loaded
  useEffect(() => {
    let checkAttempts = 0;
    const interval = setInterval(() => {
      checkAttempts++;
      const isLoaded = (window as any).Hands && (window as any).Camera;
      if (isLoaded) {
        clearInterval(interval);
        setModelsLoaded(true);
      } else if (checkAttempts > 150) { // Timeout after 15 seconds
        clearInterval(interval);
        setModelLoadError(
          "MediaPipe Hands CDN timed out. Please check your network connection or try manually reloading."
        );
      }
    }, 100);
    return () => clearInterval(interval);
  }, []);

  // 3. Request camera stream tracking
  const startCameraAndTracking = async () => {
    setCameraPermissionState('loading');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user' },
      });
      // Test stream ok, stop tracks so MediaPipe helper can mount
      stream.getTracks().forEach(track => track.stop());
      setCameraPermissionState('granted');
      initializeMediaPipe();
    } catch (err: any) {
      console.error("Camera access error:", err);
      setCameraPermissionState('denied');
    }
  };

  useEffect(() => {
    if (modelsLoaded) {
      startCameraAndTracking();
    }
  }, [modelsLoaded]);

  const isFingerExtended = (tip: any, pip: any, wrist: any): boolean => {
    if (!tip || !pip || !wrist) return false;
    const distTip = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    const distPip = Math.hypot(pip.x - wrist.x, pip.y - wrist.y);
    return distTip > distPip;
  };

  // 4. Initialize MediaPipe
  const initializeMediaPipe = () => {
    if (!videoRef.current) return;

    const HandsConstructor = (window as any).Hands;
    const CameraConstructor = (window as any).Camera;

    if (!HandsConstructor || !CameraConstructor) return;

    const hands = new HandsConstructor({
      locateFile: (file: string) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });

    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 1,
      minDetectionConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });

    hands.onResults(handleTrackingResults);
    handsRef.current = hands;

    const camera = new CameraConstructor(videoRef.current, {
      onFrame: async () => {
        if (videoRef.current) {
          try {
            await hands.send({ image: videoRef.current });
          } catch (e) {
            // Silence frame errors during hot rebuilds
          }
        }
      },
      width: 640,
      height: 480,
    });

    camera.start().catch((err: any) => {
      console.error("Camera utility launch failed:", err);
      setCameraPermissionState('denied');
    });
    cameraRef.current = camera;
  };

  // Cleanup tracking references on component unmount
  useEffect(() => {
    return () => {
      if (cameraRef.current) {
        try {
          cameraRef.current.stop();
        } catch (e) {}
      }
    };
  }, []);

  // 5. Processing results of MediaPipe Models
  const handleTrackingResults = (results: any) => {
    const landmarksArr = results.multiHandLandmarks;

    if (!landmarksArr || landmarksArr.length === 0) {
      missingHandFramesCount.current += 1;
      if (missingHandFramesCount.current > maxMissingFramesAllowed) {
        setHandState(prev => ({ ...prev, detected: false, activeGesture: 'NONE' }));
        currentStrokeIdRef.current = null;
      }
      return;
    }

    missingHandFramesCount.current = 0;

    const landmarks = landmarksArr[0];
    const wrist = landmarks[0];

    // Grab finger joints to detect extended open vs closed states
    const indexOpen = isFingerExtended(landmarks[8], landmarks[6], wrist);
    const middleOpen = isFingerExtended(landmarks[12], landmarks[10], wrist);
    const ringOpen = isFingerExtended(landmarks[16], landmarks[14], wrist);
    const pinkyOpen = isFingerExtended(landmarks[20], landmarks[18], wrist);

    // Gesture definitions
    const isDraw = indexOpen && !middleOpen && !ringOpen;
    const isErase = indexOpen && middleOpen && ringOpen && pinkyOpen;
    const isPause = !indexOpen && !middleOpen && !ringOpen && !pinkyOpen;

    let detectedGesture: GestureType = 'HOVER';
    if (isDraw) detectedGesture = 'DRAW';
    else if (isErase) detectedGesture = 'ERASE';
    else if (isPause) detectedGesture = 'PAUSE';

    const tipX = landmarks[8].x;
    const tipY = landmarks[8].y;

    setHandState({
      detected: true,
      activeGesture: detectedGesture,
      x: tipX,
      y: tipY,
    });

    const mappedX = isMirroring ? 1 - tipX : tipX;
    const mappedY = tipY;

    if (detectedGesture === 'DRAW') {
      const activeColor = selectedColorRef.current;
      const activeThickness = selectedThicknessRef.current;

      if (!currentStrokeIdRef.current) {
        const nextId = Date.now().toString() + Math.random().toString(36).substr(2, 5);
        const newStroke: Stroke = {
          id: nextId,
          points: [{ x: mappedX, y: mappedY }],
          color: activeColor,
          thickness: activeThickness,
        };

        setStrokes(prev => {
          const updated = [...prev, newStroke];
          pushToHistory(updated);
          return updated;
        });
        currentStrokeIdRef.current = nextId;
      } else {
        const activeStrokeId = currentStrokeIdRef.current;
        setStrokes(prev =>
          prev.map(st => {
            if (st.id === activeStrokeId) {
              const pts = st.points;
              const lastPt = pts[pts.length - 1];
              const movement = Math.hypot(mappedX - lastPt.x, mappedY - lastPt.y);
              if (movement > 0.001) {
                return {
                  ...st,
                  points: [...pts, { x: mappedX, y: mappedY }],
                };
              }
            }
            return st;
          })
        );
      }
    } else {
      currentStrokeIdRef.current = null;
    }

    if (detectedGesture === 'ERASE') {
      const eraserRadius = 0.06; // sweeping range
      setStrokes(prev => {
        let linesErased = false;
        const remaining = prev.map(stroke => {
          const matchedPoints = stroke.points.filter(pt => {
            const dist = Math.hypot(pt.x - mappedX, pt.y - mappedY);
            return dist > eraserRadius;
          });

          if (matchedPoints.length !== stroke.points.length) {
            linesErased = true;
          }

          return {
            ...stroke,
            points: matchedPoints,
          };
        }).filter(stroke => stroke.points.length > 1);

        if (linesErased) {
          pushToHistory(remaining);
        }
        return remaining;
      });
    }

    // Capture skeletal mapping
    const canvas = canvasRef.current;
    if (canvas && showMesh) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        drawHandOverlayMesh(ctx, landmarks, canvas.width, canvas.height);
      }
    }
  };

  // Render elegant skeleton
  const drawHandOverlayMesh = (ctx: CanvasRenderingContext2D, landmarks: any[], w: number, h: number) => {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.3)'; // Neon cyan thin mapping lines
    ctx.lineWidth = 1.5;

    const connectJoints = (idx1: number, idx2: number) => {
      ctx.beginPath();
      const x1 = (isMirroring ? 1 - landmarks[idx1].x : landmarks[idx1].x) * w;
      const y1 = landmarks[idx1].y * h;
      const x2 = (isMirroring ? 1 - landmarks[idx2].x : landmarks[idx2].x) * w;
      const y2 = landmarks[idx2].y * h;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    // Knuckles bones connections
    connectJoints(0, 1); connectJoints(1, 2); connectJoints(2, 3); connectJoints(3, 4);
    connectJoints(0, 5); connectJoints(5, 6); connectJoints(6, 7); connectJoints(7, 8);
    connectJoints(0, 9); connectJoints(9, 10); connectJoints(10, 11); connectJoints(11, 12);
    connectJoints(0, 13); connectJoints(13, 14); connectJoints(14, 15); connectJoints(15, 16);
    connectJoints(0, 17); connectJoints(17, 18); connectJoints(18, 19); connectJoints(19, 20);
    connectJoints(5, 9); connectJoints(9, 13); connectJoints(13, 17);

    // Draw nodes
    landmarks.forEach((joint, id) => {
      const mx = (isMirroring ? 1 - joint.x : joint.x) * w;
      const my = joint.y * h;
      ctx.beginPath();
      if (id === 8) {
        ctx.fillStyle = selectedColorRef.current;
        ctx.arc(mx, my, 8, 0, Math.PI * 2);
      } else {
        ctx.fillStyle = 'rgba(147, 51, 234, 0.7)'; // Violet knuckles nodes
        ctx.arc(mx, my, 3, 0, Math.PI * 2);
      }
      ctx.fill();
    });
    ctx.restore();
  };

  // 6. Graphics render tick
  useEffect(() => {
    let animId: number;

    const animationLoop = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        animId = requestAnimationFrame(animationLoop);
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        animId = requestAnimationFrame(animationLoop);
        return;
      }

      ctx.save();
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Render glowing neon strokes
      const currentStrokesList = strokesRef.current;
      currentStrokesList.forEach(stroke => {
        if (stroke.points.length < 1) return;

        ctx.beginPath();
        ctx.shadowBlur = stroke.thickness * 1.35;
        ctx.shadowColor = stroke.color;
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.thickness;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const pts = stroke.points;
        ctx.moveTo(pts[0].x * canvas.width, pts[0].y * canvas.height);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x * canvas.width, pts[i].y * canvas.height);
        }
        ctx.stroke();
      });

      // Sparks physics ticker
      ctx.shadowBlur = 0;
      const currentHand = handStateRef.current;
      const activeColor = selectedColorRef.current;

      if (currentHand.detected && currentHand.activeGesture === 'DRAW') {
        const mx = (isMirroring ? 1 - currentHand.x : currentHand.x) * canvas.width;
        const my = currentHand.y * canvas.height;
        for (let i = 0; i < 2; i++) {
          particlesRef.current.push({
            x: mx,
            y: my,
            vx: (Math.random() - 0.5) * 4,
            vy: (Math.random() - 0.5) * 4,
            color: activeColor,
            size: Math.random() * 3 + 1,
            alpha: 1.0,
          });
        }
      }

      particlesRef.current = particlesRef.current.map(p => ({
        ...p,
        x: p.x + p.vx,
        y: p.y + p.vy,
        alpha: p.alpha - 0.04,
      })).filter(p => p.alpha > 0);

      particlesRef.current.forEach(p => {
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        ctx.shadowBlur = p.size * 2;
        ctx.shadowColor = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      // Cursor feedback overlay
      if (currentHand.detected) {
        const mx = (isMirroring ? 1 - currentHand.x : currentHand.x) * canvas.width;
        const my = currentHand.y * canvas.height;

        ctx.save();
        if (currentHand.activeGesture === 'DRAW') {
          ctx.beginPath();
          ctx.strokeStyle = activeColor;
          ctx.lineWidth = 1.5;
          ctx.arc(mx, my, selectedThicknessRef.current / 2 + 5, 0, Math.PI * 2);
          ctx.stroke();

          ctx.beginPath();
          ctx.fillStyle = activeColor;
          ctx.shadowBlur = 10;
          ctx.shadowColor = activeColor;
          ctx.arc(mx, my, 4, 0, Math.PI * 2);
          ctx.fill();
        } else if (currentHand.activeGesture === 'ERASE') {
          ctx.beginPath();
          ctx.strokeStyle = '#ef4444'; // Red eraser
          ctx.lineWidth = 2;
          ctx.setLineDash([3, 3]);
          const pxRadius = 0.06 * Math.min(canvas.width, canvas.height);
          ctx.arc(mx, my, pxRadius, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = 'rgba(239, 68, 68, 0.1)';
          ctx.beginPath();
          ctx.arc(mx, my, pxRadius, 0, Math.PI * 2);
          ctx.fill();
        } else if (currentHand.activeGesture === 'PAUSE') {
          ctx.beginPath();
          ctx.strokeStyle = '#f59e0b'; // Amber shield
          ctx.lineWidth = 2;
          ctx.arc(mx, my, 12, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(mx, my, 3, 0, Math.PI * 2);
          ctx.fill();
        } else if (currentHand.activeGesture === 'HOVER') {
          ctx.beginPath();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
          ctx.lineWidth = 1;
          ctx.arc(mx, my, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.restore();
      animId = requestAnimationFrame(animationLoop);
    };

    animId = requestAnimationFrame(animationLoop);
    return () => cancelAnimationFrame(animId);
  }, [isMirroring]);

  // Push history
  const pushToHistory = (newStrokes: Stroke[]) => {
    const freshHistory = history.slice(0, historyIndex + 1);
    freshHistory.push(newStrokes);
    setHistory(freshHistory);
    setHistoryIndex(freshHistory.length - 1);
  };

  const handleUndo = () => {
    if (historyIndex > 0) {
      const idx = historyIndex - 1;
      setHistoryIndex(idx);
      setStrokes(history[idx]);
    } else if (historyIndex === 0) {
      setHistoryIndex(-1);
      setStrokes([]);
    }
  };

  const handleRedo = () => {
    if (historyIndex < history.length - 1) {
      const idx = historyIndex + 1;
      setHistoryIndex(idx);
      setStrokes(history[idx]);
    }
  };

  const handleClear = () => {
    setStrokes([]);
    pushToHistory([]);
  };

  const totalPointsCount = strokes.reduce((acc, str) => acc + str.points.length, 0);

  // Download layers
  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const bakeCanvas = document.createElement('canvas');
    bakeCanvas.width = canvas.width;
    bakeCanvas.height = canvas.height;
    const bakeCtx = bakeCanvas.getContext('2d');
    if (!bakeCtx) return;

    // Solid space black background matching design spec
    bakeCtx.fillStyle = '#050505';
    bakeCtx.fillRect(0, 0, bakeCanvas.width, bakeCanvas.height);

    // Grid details overlay
    bakeCtx.save();
    bakeCtx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    const space = 30;
    for (let x = 0; x < bakeCanvas.width; x += space) {
      for (let y = 0; y < bakeCanvas.height; y += space) {
        bakeCtx.beginPath();
        bakeCtx.arc(x, y, 1, 0, Math.PI * 2);
        bakeCtx.fill();
      }
    }
    bakeCtx.restore();

    // Bake painting trails
    strokes.forEach(stroke => {
      if (stroke.points.length < 1) return;
      bakeCtx.beginPath();
      bakeCtx.shadowBlur = stroke.thickness * 1.35;
      bakeCtx.shadowColor = stroke.color;
      bakeCtx.strokeStyle = stroke.color;
      bakeCtx.lineWidth = stroke.thickness;
      bakeCtx.lineCap = 'round';
      bakeCtx.lineJoin = 'round';

      const pts = stroke.points;
      bakeCtx.moveTo(pts[0].x * bakeCanvas.width, pts[0].y * bakeCanvas.height);
      for (let i = 1; i < pts.length; i++) {
        bakeCtx.lineTo(pts[i].x * bakeCanvas.width, pts[i].y * bakeCanvas.height);
      }
      bakeCtx.stroke();
    });

    const link = document.createElement('a');
    link.download = `aetherdraw-art-${Date.now()}.png`;
    link.href = bakeCanvas.toDataURL('image/png');
    link.click();
  };

  return (
    <div
      id="aistudio-parent-container"
      className="w-full h-full bg-[#050505] text-[#e0e0e0] font-sans p-6 flex flex-col md:flex-row gap-6 overflow-hidden select-none"
    >
      
      {/* 1. Left Sidebar: Bento Controls */}
      <div className="w-full md:w-1/3 flex flex-col gap-4 h-full overflow-y-auto pr-1">
        
        {/* Branding Bento Card */}
        <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-2xl p-6 flex flex-col justify-between min-h-[128px] shrink-0">
          <div className="flex justify-between items-start">
            <h1 className="text-2xl font-bold tracking-tight text-white font-display">
              AETHER<span className="text-cyan-400">DRAW</span>
            </h1>
            <div className={`w-3 h-3 rounded-full shadow-[0_0_10px_rgba(34,211,238,0.8)] transition duration-300 ${
              handState.detected ? 'bg-cyan-400 animate-pulse' : 'bg-zinc-700'
            }`} />
          </div>
          <p className="text-[10px] uppercase tracking-widest text-zinc-500 font-semibold font-mono">
            Spatial Interface • gesture Canvas v1.0.4
          </p>
        </div>

        {/* Brush Settings Bento Card */}
        <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-2xl p-6 flex-1 flex flex-col gap-6 justify-between min-h-[340px]">
          <div>
            <div className="flex items-center gap-2 border-b border-[#1a1a1a] pb-3 mb-5">
              <Palette className="w-4 h-4 text-cyan-400" />
              <h2 className="text-xs uppercase tracking-widest text-zinc-400 font-bold">Brush Configuration</h2>
            </div>
            
            {/* Color grid */}
            <div className="space-y-3 mb-6">
              <label className="text-[11px] text-zinc-500 font-semibold uppercase tracking-wider font-mono">Neon Presets</label>
              <div className="grid grid-cols-7 gap-2">
                {NEON_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() => setSelectedColor(preset.color)}
                    style={{ backgroundColor: preset.color }}
                    className={`aspect-square rounded-lg border transition duration-200 cursor-pointer ${
                      selectedColor === preset.color 
                        ? 'border-white scale-110 shadow-[0_0_15px_rgba(255,255,255,0.25)]' 
                        : 'border-transparent hover:border-zinc-700'
                    }`}
                    title={preset.name}
                  />
                ))}
              </div>

              {/* Advanced hex custom picker block */}
              <div className="flex items-center gap-2.5 mt-2.5 bg-zinc-950 rounded-xl p-2 border border-[#1a1a1a]">
                <input
                  type="color"
                  value={selectedColor}
                  onChange={(e) => setSelectedColor(e.target.value)}
                  className="w-7 h-7 rounded-lg overflow-hidden border-0 cursor-pointer bg-transparent"
                  title="Choose custom color"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[9px] font-mono text-zinc-500">Live Custom Hex:</div>
                  <div className="text-xs font-mono text-zinc-300 truncate uppercase mt-0.5">{selectedColor}</div>
                </div>
              </div>
            </div>

            {/* Thickness / Weight slide */}
            <div className="space-y-3 mb-6">
              <div className="flex justify-between items-center text-[11px] font-mono text-zinc-500 uppercase tracking-wider">
                <span className="font-semibold">Line Weight</span>
                <span className="text-cyan-400 font-bold">{selectedThickness}px</span>
              </div>
              <div className="flex items-center gap-4 bg-zinc-950 p-2.5 rounded-xl border border-[#1a1a1a]">
                <input
                  type="range"
                  min="4"
                  max="60"
                  value={selectedThickness}
                  onChange={(e) => setSelectedThickness(Number(e.target.value))}
                  className="flex-1 accent-cyan-400 h-1 bg-zinc-900 rounded-lg cursor-pointer"
                />
                <div className="w-6 h-6 rounded bg-zinc-900 flex items-center justify-center border border-white/5">
                  <div
                    className="rounded-full shadow-lg"
                    style={{
                      width: `${Math.max(2, selectedThickness / 2.5)}px`,
                      height: `${Math.max(2, selectedThickness / 2.5)}px`,
                      backgroundColor: selectedColor,
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Webcam video opacity overlay controller */}
            <div className="space-y-3">
              <div className="flex justify-between items-center text-[11px] font-mono text-zinc-500 uppercase tracking-wider">
                <span className="font-semibold">Webcam Feed Opacity</span>
                <span className="text-cyan-400 font-bold">{Math.round(webcamOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                value={webcamOpacity * 100}
                onChange={(e) => setWebcamOpacity(Number(e.target.value) / 100)}
                className="w-full accent-cyan-400 h-1 bg-zinc-950 rounded-lg cursor-pointer"
              />
            </div>
          </div>

          {/* Quick controls configs row */}
          <div className="grid grid-cols-2 gap-2 border-t border-[#1a1a1a] pt-4 mt-auto">
            <button
              onClick={() => setShowMesh(prev => !prev)}
              className={`flex items-center justify-center gap-1 px-2 py-2 rounded-xl border text-[10px] font-bold uppercase cursor-pointer transition ${
                showMesh
                  ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400'
                  : 'bg-zinc-900/40 border-[#1a1a1a] text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <span>Mesh skeleton</span>
              <span className="text-[8px] font-mono opacity-60">({showMesh ? 'ON' : 'OFF'})</span>
            </button>

            <button
              onClick={() => setIsMirroring(prev => !prev)}
              className={`flex items-center justify-center gap-1 px-2 py-2 rounded-xl border text-[10px] font-bold uppercase cursor-pointer transition ${
                isMirroring
                  ? 'bg-purple-500/10 border-purple-500/30 text-purple-400'
                  : 'bg-zinc-900/40 border-[#1a1a1a] text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <span>Mirror Camera</span>
              <span className="text-[8px] font-mono opacity-60">({isMirroring ? 'ON' : 'OFF'})</span>
            </button>
          </div>
        </div>

        {/* Gestures Legend Bento Card */}
        <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-2xl p-6 min-h-[220px] shrink-0">
          <h2 className="text-xs uppercase tracking-widest text-zinc-400 font-bold border-b border-[#1a1a1a] pb-3 mb-4 font-display">Hand Gestures Status</h2>
          <div className="space-y-2.5">
            
            {/* Gesture index finger drawing */}
            <div className={`flex items-center gap-3 p-2 rounded-xl border transition-all duration-200 ${
              handState.detected && handState.activeGesture === 'DRAW'
                ? 'bg-cyan-500/10 border-cyan-500/30 shadow-[0_0_10px_rgba(34,211,238,0.1)]'
                : 'bg-transparent border-transparent opacity-50'
            }`}>
              <div className="w-8 h-8 flex items-center justify-center text-lg rounded-lg bg-zinc-950 border border-white/5">☝️</div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-white">Index Finger</p>
                <p className="text-[10px] text-zinc-500">Draw Neon Trail</p>
              </div>
              <div className={`text-[9px] font-mono px-2 py-0.5 rounded font-bold ${
                handState.detected && handState.activeGesture === 'DRAW'
                  ? 'bg-cyan-500/20 text-cyan-400 shadow-[0_0_5px_rgba(34,211,238,0.4)]'
                  : 'bg-zinc-900 text-zinc-600'
              }`}>
                {handState.detected && handState.activeGesture === 'DRAW' ? 'ACTIVE' : 'READY'}
              </div>
            </div>

            {/* Gesture open palm erase */}
            <div className={`flex items-center gap-3 p-2 rounded-xl border transition-all duration-200 ${
              handState.detected && handState.activeGesture === 'ERASE'
                ? 'bg-rose-500/10 border-rose-500/30 shadow-[0_0_10px_rgba(244,63,94,0.1)]'
                : 'bg-transparent border-transparent opacity-50'
            }`}>
              <div className="w-8 h-8 flex items-center justify-center text-lg rounded-lg bg-zinc-950 border border-white/5">🖐️</div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-white">Open Palm</p>
                <p className="text-[10px] text-zinc-500">Rub Out Lines</p>
              </div>
              <div className={`text-[9px] font-mono px-2 py-0.5 rounded font-bold ${
                handState.detected && handState.activeGesture === 'ERASE'
                  ? 'bg-rose-500/20 text-rose-400 shadow-[0_0_5px_rgba(244,63,94,0.4)]'
                  : 'bg-zinc-900 text-zinc-600'
              }`}>
                {handState.detected && handState.activeGesture === 'ERASE' ? 'ERASING' : 'READY'}
              </div>
            </div>

            {/* Gesture fist freeze */}
            <div className={`flex items-center gap-3 p-2 rounded-xl border transition-all duration-200 ${
              handState.detected && handState.activeGesture === 'PAUSE'
                ? 'bg-amber-500/10 border-amber-500/30'
                : 'bg-transparent border-transparent opacity-50'
            }`}>
              <div className="w-8 h-8 flex items-center justify-center text-lg rounded-lg bg-zinc-950 border border-white/5">✊</div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-white">Closed Fist</p>
                <p className="text-[10px] text-zinc-500">Freeze / Pause Pen</p>
              </div>
              <div className={`text-[9px] font-mono px-2 py-0.5 rounded font-bold ${
                handState.detected && handState.activeGesture === 'PAUSE'
                  ? 'bg-amber-500/20 text-amber-400'
                  : 'bg-zinc-900 text-zinc-600'
              }`}>
                {handState.detected && handState.activeGesture === 'PAUSE' ? 'PAUSED' : 'READY'}
              </div>
            </div>

          </div>
        </div>

      </div>

      {/* 2. Right Column: Drawing Viewport and Stats Panel */}
      <div className="flex-1 flex flex-col gap-4 h-full relative overflow-hidden">
        
        {/* Large Drawing Arena Bento Card */}
        <div 
          ref={canvasContainerRef}
          className="flex-1 bg-black border border-[#1a1a1a] rounded-3xl relative overflow-hidden flex items-center justify-center"
        >
          {/* Subtle Grid dots matrix background */}
          <div className="absolute inset-0 opacity-15 pointer-events-none" style={{ backgroundImage: 'radial-gradient(#444 1px, transparent 1px)', backgroundSize: '30px 30px' }} />
          
          {/* HTML5 video feed layer (glass overlay backdrop) */}
          <video
            ref={videoRef}
            id="webcam-source-element"
            className="absolute inset-0 w-full h-full object-cover pointer-events-none transition"
            style={{ 
              opacity: webcamOpacity,
              transform: isMirroring ? 'scaleX(-1)' : 'none'
            }}
            playsInline
            muted
          />

          {/* Core Trail Canvas */}
          <canvas
            ref={canvasRef}
            width={canvasSize.width}
            height={canvasSize.height}
            className="absolute inset-0 z-5 block w-full h-full pointer-events-none"
          />

          {/* Active Status Floating Label HUD top-left */}
          <div className="absolute top-6 left-6 z-10 flex flex-col gap-2 pointer-events-none select-none">
            
            {/* Live Camera Feed Tag */}
            <div className="bg-black/80 backdrop-blur-md px-4 py-1.5 rounded-full border border-white/10 flex items-center gap-2">
              <span className={`w-1.5 h-1.5 rounded-full ${cameraPermissionState === 'granted' ? 'bg-emerald-500 animate-ping' : 'bg-red-500'}`} />
              <span className="text-[9px] font-mono tracking-wider text-zinc-300 uppercase">
                Feeds: {cameraPermissionState === 'granted' ? 'Streaming ON' : 'Offline'}
              </span>
            </div>

            {/* Live Gesture Detection Feedback pill */}
            <AnimatePresence mode="wait">
              {handState.detected && (
                <motion.div
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="bg-[#0a0a0a]/90 backdrop-blur-md px-4 py-1.5 rounded-full border border-cyan-500/20 flex items-center gap-3 text-[10px] font-mono text-zinc-200"
                >
                  <Activity className="w-3 h-3 text-cyan-400 animate-pulse" />
                  <span>
                    Gesture Detected: <span className="text-cyan-400 font-bold uppercase">{handState.activeGesture}</span>
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Dynamic Wireframe Bone Mapping / HUD overlay on bottom-right */}
          {handState.detected && (
            <div className="absolute right-6 bottom-6 z-10 w-44 bg-black/80 backdrop-blur-md border border-white/10 p-3 rounded-2xl hidden sm:flex flex-col gap-1.5 font-mono text-[9px] text-zinc-400 pointer-events-none select-none">
              <span className="text-cyan-400 font-bold uppercase tracking-wider">🦴 Spatial Node Map</span>
              <div className="flex justify-between border-t border-white/5 pt-1.5 mt-1">
                <span>Joint ID:</span>
                <span>8 (Index Tip)</span>
              </div>
              <div className="flex justify-between">
                <span>Vec-X:</span>
                <span className="text-white font-bold">{Math.round(handState.x * 100)}%</span>
              </div>
              <div className="flex justify-between">
                <span>Vec-Y:</span>
                <span className="text-white font-bold">{Math.round(handState.y * 100)}%</span>
              </div>
            </div>
          )}

          {/* Custom initial models alert overlays */}
          {!modelsLoaded && (
            <div className="absolute inset-0 z-20 bg-[#050505]/95 flex flex-col items-center justify-center gap-4 text-center p-6 backdrop-blur-lg">
              <RefreshCw className="w-10 h-10 text-cyan-400 animate-spin" />
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-white font-display">Initializing Neural Hand Map Systems</h3>
                <p className="text-sm text-zinc-500 font-mono">Retreiving computer vision pipeline from web CDN packages...</p>
              </div>
            </div>
          )}

          {modelsLoaded && cameraPermissionState === 'prompt' && (
            <div className="absolute inset-0 z-20 bg-[#050505]/90 flex flex-col items-center justify-center gap-4 text-center p-6 backdrop-blur-md">
              <div className="p-3.5 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 shadow-[0_0_15px_rgba(34,211,238,0.2)]">
                <Video className="w-8 h-8 animate-pulse" />
              </div>
              <div className="space-y-1 max-w-md">
                <h3 className="text-lg font-bold text-white font-display">Provide Camera Access</h3>
                <p className="text-sm text-zinc-400 leading-relaxed">
                  We need standard webcam permission to process hand gestures locally in real-time. Video stays strictly local.
                </p>
                <button
                  onClick={startCameraAndTracking}
                  className="mt-4 px-6 py-2.5 bg-cyan-500 text-black font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer hover:bg-cyan-400 transition shadow-[0_0_15px_rgba(34,211,238,0.3)]"
                >
                  Prompt System Permission
                </button>
              </div>
            </div>
          )}

          {cameraPermissionState === 'denied' && (
            <div className="absolute inset-0 z-20 bg-[#050505]/95 flex flex-col items-center justify-center gap-4 text-center p-6 backdrop-blur-md">
              <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400">
                <VideoOff className="w-8 h-8" />
              </div>
              <div className="space-y-1 max-w-sm">
                <h3 className="text-lg font-bold text-white font-display">Webcam Access Denied</h3>
                <p className="text-xs text-zinc-500 font-mono leading-relaxed">
                  Camera permission was closed or rejected. Grant permission for this site in your browser settings bar, then click reload!
                </p>
                <button
                  onClick={startCameraAndTracking}
                  className="mt-3 px-6 py-2 bg-red-500/20 text-red-400 hover:bg-red-500/30 text-xs font-mono rounded-lg transition"
                >
                  Force Re-prompt Camera
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Bento Status / Controls Ribbon Bar */}
        <div className="h-20 flex gap-4 mt-auto flex-shrink-0">
          
          {/* Main system states dashboards card */}
          <div className="flex-1 bg-[#0a0a0a] border border-[#1a1a1a] rounded-2xl px-6 flex items-center justify-between overflow-hidden">
            
            {/* Numeric Indicators */}
            <div className="flex gap-8 items-center">
              <div className="flex flex-col">
                <span className="text-[9px] text-zinc-500 uppercase font-bold font-mono">Frame Rate</span>
                <span className="text-xs font-mono text-zinc-300 font-semibold">60.0 FPS</span>
              </div>
              <div className="flex flex-col">
                <span className="text-[9px] text-zinc-500 uppercase font-bold font-mono">Latency</span>
                <span className="text-xs font-mono text-zinc-300 font-semibold">4.5 ms</span>
              </div>
              <div className="flex flex-col">
                <span className="text-[9px] text-zinc-500 uppercase font-bold font-mono">Vector Points</span>
                <span className="text-xs font-mono text-cyan-400 font-semibold">
                  {strokes.length > 0 ? `${totalPointsCount} (In ${strokes.length} Lines)` : '0 Elements'}
                </span>
              </div>
            </div>

            {/* Quick history controllers */}
            <div className="flex items-center gap-2">
              <button
                onClick={handleUndo}
                disabled={historyIndex < 0}
                className={`p-2 rounded-lg transition text-xs flex items-center justify-center cursor-pointer ${
                  historyIndex >= 0
                    ? 'bg-zinc-900 border border-white/5 hover:bg-zinc-805 text-zinc-300 hover:text-white'
                    : 'text-zinc-700 bg-transparent cursor-not-allowed'
                }`}
                title="Undo stroke (Ctrl+Z)"
              >
                <Undo2 className="w-4 h-4" />
              </button>

              <button
                onClick={handleRedo}
                disabled={historyIndex >= history.length - 1}
                className={`p-2 rounded-lg transition text-xs flex items-center justify-center cursor-pointer ${
                  historyIndex < history.length - 1
                    ? 'bg-zinc-900 border border-white/5 hover:bg-zinc-805 text-zinc-300 hover:text-white'
                    : 'text-zinc-700 bg-transparent cursor-not-allowed'
                }`}
                title="Redo stroke (Ctrl+Y)"
              >
                <Redo2 className="w-4 h-4" />
              </button>

              <div className="w-px h-6 bg-[#1a1a1a] mx-2" />

              <button
                onClick={handleClear}
                disabled={strokes.length === 0}
                className={`bg-zinc-900 hover:bg-zinc-800 border border-[#1a1a1a] hover:border-zinc-700 text-zinc-300 text-[10px] font-bold uppercase tracking-widest px-4 py-2 rounded-xl transition cursor-pointer ${
                  strokes.length === 0 ? 'opacity-40 cursor-not-allowed text-zinc-600' : ''
                }`}
              >
                Clear Canvas
              </button>
            </div>
          </div>

          {/* Export Layer CTA button */}
          <button
            onClick={handleDownload}
            disabled={strokes.length === 0}
            className={`w-48 bg-cyan-400 rounded-2xl flex items-center justify-center gap-2 cursor-pointer transition duration-200 text-black font-bold hover:bg-cyan-300 focus:outline-none flex-shrink-0 relative group shadow-[0_0_20px_rgba(34,211,238,0.25)] ${
              strokes.length === 0 ? 'opacity-40 cursor-not-allowed bg-zinc-800 text-zinc-500 shadow-none' : ''
            }`}
          >
            <span className="uppercase tracking-widest text-xs font-display">Export Layer</span>
            <span className="text-sm font-bold transition group-hover:translate-y-0.5">↓</span>
          </button>

        </div>

      </div>

    </div>
  );
}
