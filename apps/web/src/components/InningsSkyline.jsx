import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Component, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

/* The innings as a 3D skyline: one tower per over, one layer per ball, layer height = runs.
   Only real ball data is drawn. Frames render on demand, so the scene is idle between balls. */

const MAX_OVERS = 10;
const MIN_OVERS = 6;
const SPACING = 1.15;
const SIDE = 0.8;
const RUN_H = 0.24;
const DOT_H = 0.07;
const GAP = 0.035;
const DROP = 4;
const MAX_TURN = 1.05;

function kindOf(b) {
  if (b.isWicket) return 'wicket';
  if (b.extraType === 'wide' || b.extraType === 'noball') return 'extra';
  if (b.runsBatter === 6) return 'six';
  if (b.runsBatter === 4) return 'four';
  return b.runsBatter + b.extras === 0 ? 'dot' : 'run';
}

function buildTowers(balls, match) {
  const byOver = new Map();
  for (const b of balls) {
    if (b.cycle !== match.cycle || b.innings !== match.innings) continue;
    const list = byOver.get(b.over) ?? [];
    list.push(b);
    byOver.set(b.over, list);
  }
  const current = Math.max(1, ...byOver.keys());
  const last = Math.min(match.oversLimit, Math.max(current, MIN_OVERS));
  const first = Math.max(
    1,
    Math.min(last - MIN_OVERS + 1, current - MAX_OVERS + 1),
    last - MAX_OVERS + 1,
  );
  const towers = [];
  for (let over = first; over <= last; over += 1) {
    const list = byOver.get(over) ?? [];
    towers.push({
      over,
      total: list.reduce((s, b) => s + b.runsBatter + b.extras, 0),
      wickets: list.filter((b) => b.isWicket).length,
      layers: list.map((b) => {
        const runs = b.runsBatter + b.extras;
        return {
          seq: b.seq,
          h: runs === 0 ? DOT_H : runs * RUN_H,
          kind: kindOf(b),
        };
      }),
    });
  }
  return towers;
}

const FALLBACK = {
  team: 'rgb(30, 70, 55)',
  ink: 'rgb(25, 28, 36)',
  soft: 'rgb(100, 104, 115)',
  out: 'rgb(200, 40, 40)',
  panel: 'rgb(240, 242, 246)',
  line: 'rgb(215, 218, 224)',
};

/** Resolves a CSS colour token (oklch) to an rgb() string three.js can parse. */
function readColor(el, name, fallback) {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  if (!raw) return fallback;
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  const ctx = c.getContext('2d');
  if (!ctx) return fallback;
  ctx.fillStyle = fallback;
  ctx.fillStyle = raw;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${d[0] ?? 0}, ${d[1] ?? 0}, ${d[2] ?? 0})`;
}

function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

function layerColor(kind, p) {
  const team = new THREE.Color(p.team);
  const panel = new THREE.Color(p.panel);
  switch (kind) {
    case 'wicket':
      return p.out;
    case 'six':
      return p.ink;
    case 'four':
      return `#${team.clone().lerp(new THREE.Color(p.ink), 0.35).getHexString()}`;
    case 'extra':
      return `#${team.clone().lerp(panel, 0.55).getHexString()}`;
    case 'dot':
      return `#${new THREE.Color(p.soft).lerp(panel, 0.45).getHexString()}`;
    default:
      return p.team;
  }
}

function Slab({ y, h, color, ballColor, drop }) {
  const ref = useRef(null);
  const offset = useRef(drop ? DROP : 0);
  const invalidate = useThree((s) => s.invalidate);

  useFrame((_, delta) => {
    const g = ref.current;
    if (!g) return;
    if (offset.current > 0) {
      const dt = Math.min(delta, 0.05);
      offset.current = Math.max(
        0,
        offset.current - dt * (2.5 + offset.current * 7),
      );
      invalidate();
    }
    g.position.y = y + h / 2 + offset.current;
  });

  return (
    <group ref={ref} position={[0, y + h / 2 + (drop ? DROP : 0), 0]}>
      <mesh castShadow receiveShadow>
        <boxGeometry args={[SIDE, h, SIDE]} />
        <meshLambertMaterial color={color} />
      </mesh>
      {ballColor && (
        <mesh position={[0, h / 2 + 0.2, 0]} castShadow>
          <sphereGeometry args={[0.2, 24, 16]} />
          <meshLambertMaterial color={ballColor} />
        </mesh>
      )}
    </group>
  );
}

function Label({ text, color, position, size }) {
  const texture = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.font = '700 76px Archivo, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = color;
      ctx.fillText(text, 128, 68);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [text, color]);

  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <sprite position={position} scale={[size * 2, size, 1]}>
      <spriteMaterial map={texture} transparent depthWrite={false} />
    </sprite>
  );
}

function Rig({ width, height }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    camera.position.set(6, 5.5, 11);
    camera.zoom = Math.min(
      size.width / (width * 1.04),
      size.height / (height * 1.18 + 4.3),
    );
    camera.lookAt(0, height * 0.46, 0);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, size.width, size.height, width, height, invalidate]);
  return null;
}

function Scene({ towers, palette, turn, animate }) {
  const group = useRef(null);
  const settled = useRef(false);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    settled.current = true;
  }, []);

  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    const diff = turn.current - g.rotation.y;
    if (Math.abs(diff) > 0.001) {
      g.rotation.y += animate
        ? diff * Math.min(1, Math.min(delta, 0.05) * 12)
        : diff;
      invalidate();
    }
  });

  const width = towers.length * SPACING + 1;
  const tallest = Math.max(
    3,
    ...towers.map(
      (t) =>
        t.layers.reduce((s, l) => s + l.h + GAP, 0) +
        (t.wickets > 0 ? 0.5 : 0),
    ),
  );
  const x0 = -((towers.length - 1) * SPACING) / 2;
  const liveOver = [...towers].reverse().find((t) => t.layers.length > 0)?.over;

  return (
    <>
      <Rig width={width} height={tallest} />
      <ambientLight intensity={2.1} />
      <directionalLight
        position={[-5, 12, 7]}
        intensity={1.7}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0006}
        shadow-normalBias={0.03}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={12}
        shadow-camera-bottom={-6}
        shadow-camera-near={1}
        shadow-camera-far={40}
      />
      <group ref={group}>
        <mesh position={[0, -0.06, 0]} receiveShadow>
          <boxGeometry args={[width, 0.12, 2.4]} />
          <meshLambertMaterial color={palette.panel} />
        </mesh>
        {towers.map((tower, i) => {
          let y = 0;
          const x = x0 + i * SPACING;
          const isLive = tower.over === liveOver;
          return (
            <group key={tower.over} position={[x, 0, 0]}>
              <mesh position={[0, 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[SIDE, SIDE]} />
                <meshBasicMaterial
                  color={palette.line}
                  polygonOffset
                  polygonOffsetFactor={-1}
                  polygonOffsetUnits={-1}
                />
              </mesh>
              {tower.layers.map((layer) => {
                const base = y;
                y += layer.h + GAP;
                return (
                  <Slab
                    key={layer.seq}
                    y={base}
                    h={layer.h}
                    color={layerColor(layer.kind, palette)}
                    ballColor={layer.kind === 'wicket' ? palette.out : null}
                    drop={animate && settled.current}
                  />
                );
              })}
              <Label
                text={String(tower.over)}
                color={isLive ? palette.ink : palette.soft}
                position={[0, 0.02, 1.62]}
                size={0.42}
              />
              {tower.layers.length > 0 && (
                <Label
                  text={String(tower.total)}
                  color={palette.ink}
                  position={[0, y + (tower.wickets > 0 ? 0.8 : 0.42), 0]}
                  size={0.52}
                />
              )}
            </group>
          );
        })}
      </group>
    </>
  );
}

class SkylineErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export default function InningsSkyline({ balls, match }) {
  const stage = useRef(null);
  const turn = useRef(0);
  const drag = useRef(null);
  const kick = useRef(null);
  const [supported] = useState(hasWebGL);
  const [palette, setPalette] = useState(FALLBACK);
  const [animate, setAnimate] = useState(true);

  const team = match.scoreboard.battingTeam;
  const towers = useMemo(() => buildTowers(balls, match), [balls, match]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    setPalette({
      team: readColor(el, '--team', FALLBACK.team),
      ink: readColor(el, '--c-ink', FALLBACK.ink),
      soft: readColor(el, '--c-ink-soft', FALLBACK.soft),
      out: readColor(el, '--c-out', FALLBACK.out),
      panel: readColor(el, '--c-panel', FALLBACK.panel),
      line: readColor(el, '--c-line', FALLBACK.line),
    });
  }, [team]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setAnimate(!mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  if (!supported) return null;

  const setTurn = (value) => {
    turn.current = Math.max(-MAX_TURN, Math.min(MAX_TURN, value));
    kick.current?.();
  };

  const onPointerDown = (e) => {
    drag.current = { x: e.clientX, start: turn.current };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    setTurn(d.start + (e.clientX - d.x) * 0.008);
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onKeyDown = (e) => {
    if (e.key === 'ArrowLeft') setTurn(turn.current - 0.2);
    else if (e.key === 'ArrowRight') setTurn(turn.current + 0.2);
    else if (e.key === 'Home') setTurn(0);
    else return;
    e.preventDefault();
  };

  const bowled = towers.filter((t) => t.layers.length > 0);
  const summary =
    bowled.length === 0
      ? 'No balls bowled yet this innings.'
      : `Runs per over this innings. ${bowled
          .map(
            (t) =>
              `Over ${t.over}: ${t.total}${t.wickets > 0 ? `, ${t.wickets} wicket${t.wickets > 1 ? 's' : ''}` : ''}`,
          )
          .join('. ')}. Use the left and right arrow keys to turn the view.`;

  return (
    <section aria-label="Innings skyline" className="section-rule">
      <div className="section-head">
        <h2>Innings skyline</h2>
        <span>Drag to turn</span>
      </div>
      <SkylineErrorBoundary
        fallback={<div className="skyline skyline--idle" aria-hidden="true" />}
      >
        <div
          ref={stage}
          className="skyline"
          role="img"
          aria-label={summary}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
        >
          <Canvas
            orthographic
            flat
            shadows
            frameloop="demand"
            dpr={[1, 1.75]}
            camera={{ position: [6, 5.5, 11], zoom: 40, near: 0.1, far: 100 }}
            onCreated={(state) => {
              kick.current = () => state.invalidate();
            }}
            aria-hidden="true"
          >
            <Scene
              towers={towers}
              palette={palette}
              turn={turn}
              animate={animate}
            />
          </Canvas>
        </div>
      </SkylineErrorBoundary>
      <p className="skyline__key">
        One tower per over, one layer per ball: the thicker the layer, the more
        runs it brought.
        <span>
          <i data-k="four" />
          Four
        </span>
        <span>
          <i data-k="six" />
          Six
        </span>
        <span>
          <i data-k="wicket" />
          Wicket
        </span>
      </p>
    </section>
  );
}
