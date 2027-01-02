import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, View, type ColorValue, type ViewStyle } from "react-native";
import Svg, { Rect, type SvgProps } from "react-native-svg";
import {
  GHOST_PIXEL_BLINK_ROWS,
  NOTEBOOK_PIXEL_FLIP_ROWS,
  NOTEBOOK_PIXEL_MID_ROWS,
  NOTEBOOK_PIXEL_OPEN_ROWS,
  PIXEL_DOODLE_PALETTES,
  PIXEL_DOODLE_ROWS,
  PixelDoodleLayer,
  type PixelDoodleId,
} from "./WorkspaceDoodle";

const NATIVE = Platform.OS !== "web";

function useLoop(build: () => Animated.CompositeAnimation, deps: unknown[]) {
  useEffect(() => {
    const animation = build();
    animation.start();
    return () => animation.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function layerStyle(size: number): ViewStyle {
  return { position: "absolute", top: 0, left: 0, width: size, height: size };
}

function Sprite({
  name,
  size,
  rows,
  overlayRows,
  ...svgProps
}: {
  name: PixelDoodleId;
  size: number;
  rows?: readonly string[];
  /** Extra pixel layer drawn in the same SVG so it always shares coordinates. */
  overlayRows?: readonly string[];
} & Omit<SvgProps, "width" | "height">) {
  const palette = PIXEL_DOODLE_PALETTES[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...svgProps}>
      <PixelDoodleLayer rows={rows ?? PIXEL_DOODLE_ROWS[name]} palette={palette} />
      {overlayRows ? <PixelDoodleLayer rows={overlayRows} palette={palette} /> : null}
    </Svg>
  );
}

/** Leaf: the sprite sways while a gust of pixel dashes sweeps past. */
function PixelLeafMotion({ size }: { size: number }) {
  const sway = useRef(new Animated.Value(0)).current;
  const gust = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-leaf"]!;

  useLoop(() => {
    sway.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(650),
        Animated.timing(sway, { toValue: 1, duration: 170, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: -1, duration: 240, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: 0.7, duration: 200, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: -0.35, duration: 220, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: 0, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(1300),
      ]),
    );
  }, [sway]);

  useLoop(() => {
    gust.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(780),
        Animated.timing(gust, { toValue: 1, duration: 920, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(gust, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1450),
      ]),
    );
  }, [gust]);

  const leafTransform = [
    {
      rotate: sway.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: ["-10deg", "0deg", "10deg"],
      }),
    },
    {
      translateY: sway.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: [1, 0, -1],
      }),
    },
  ];
  const gustStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: gust.interpolate({
      inputRange: [0, 0.12, 0.72, 1],
      outputRange: [0, 0.9, 0.7, 0],
    }),
    transform: [
      {
        translateX: gust.interpolate({
          inputRange: [0, 1],
          outputRange: [-5, 8],
        }),
      },
      {
        translateY: gust.interpolate({
          inputRange: [0, 1],
          outputRange: [1.5, -1.5],
        }),
      },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: leafTransform }]}>
        <Sprite name="pixel-leaf" size={size} />
      </Animated.View>
      <Animated.View style={[layerStyle(size), gustStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={3} y={12} width={4.5} height={1.5} fill={palette.W} opacity={0.75} />
          <Rect x={9} y={12} width={3} height={1.5} fill={palette.W} opacity={0.45} />
          <Rect x={6} y={16.5} width={4.5} height={1.5} fill={palette.W} opacity={0.55} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Ghost: drifts sideways, fades in and out, and blinks by swapping frames. */
function PixelGhostMotion({ size }: { size: number }) {
  const phase = useRef(new Animated.Value(0)).current;
  const [blinking, setBlinking] = useState(false);

  useLoop(() => {
    phase.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(phase, { toValue: 0.25, duration: 1050, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(phase, { toValue: 0.6, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(phase, { toValue: 0.85, duration: 1050, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(phase, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(phase, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(700),
      ]),
    );
  }, [phase]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (ms: number, fn: () => void) => {
      timer = setTimeout(() => {
        if (!cancelled) fn();
      }, ms);
    };
    const cycle = () => {
      schedule(1750, () => {
        setBlinking(true);
        schedule(70, () => {
          setBlinking(false);
          schedule(90, () => {
            setBlinking(true);
            schedule(70, () => {
              setBlinking(false);
              schedule(1780, cycle);
            });
          });
        });
      });
    };
    cycle();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const bodyTransform = [
    {
      translateX: phase.interpolate({
        inputRange: [0, 0.25, 0.6, 0.85, 1],
        outputRange: [0, -2.2, 1.8, 0.4, 0],
      }),
    },
    {
      translateY: phase.interpolate({
        inputRange: [0, 0.25, 0.6, 0.85, 1],
        outputRange: [0, -1.8, -0.8, -2.4, 0],
      }),
    },
    {
      rotate: phase.interpolate({
        inputRange: [0, 0.25, 0.6, 0.85, 1],
        outputRange: ["0deg", "-3deg", "3deg", "-1deg", "0deg"],
      }),
    },
    {
      scale: phase.interpolate({
        inputRange: [0, 0.25, 0.6, 0.85, 1],
        outputRange: [1, 1.015, 0.985, 1.01, 1],
      }),
    },
  ];
  const bodyOpacity = phase.interpolate({
    inputRange: [0, 0.3, 0.65, 0.9, 1],
    outputRange: [1, 0.86, 1, 0.9, 1],
  });

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { opacity: bodyOpacity, transform: bodyTransform }]}>
        <Sprite
          name="pixel-ghost"
          size={size}
          rows={blinking ? GHOST_PIXEL_BLINK_ROWS : PIXEL_DOODLE_ROWS["pixel-ghost"]}
        />
      </Animated.View>
    </View>
  );
}

/** Sakura: the bloom sways while pixel petals break loose and drift away. */
function PixelSakuraMotion({ size }: { size: number }) {
  const bloom = useRef(new Animated.Value(0)).current;
  const petals = [
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
  ];
  const palette = PIXEL_DOODLE_PALETTES["pixel-sakura"]!;

  useLoop(() => {
    bloom.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(bloom, { toValue: 1, duration: 1700, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(bloom, { toValue: -1, duration: 2200, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(bloom, { toValue: 0, duration: 1700, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [bloom]);

  const petalConfigs = [
    { delay: 350, duration: 1700, dx: -7.5, dy: 7, rot: -95 },
    { delay: 1350, duration: 1500, dx: 7, dy: 8.5, rot: 110 },
    { delay: 2350, duration: 1600, dx: -2.5, dy: 9.5, rot: 65 },
  ];

  useEffect(() => {
    petals.forEach((value) => value.setValue(0));
    const loops = petals.map((value, index) => {
      const config = petalConfigs[index]!;
      return Animated.loop(
        Animated.sequence([
          Animated.delay(config.delay),
          Animated.timing(value, {
            toValue: 1,
            duration: config.duration,
            easing: Easing.out(Easing.quad),
            useNativeDriver: NATIVE,
          }),
          Animated.timing(value, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
          Animated.delay(400 + index * 180),
        ]),
      );
    });
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [petals[0], petals[1], petals[2]]);

  const flowerTransform = [
    {
      scale: bloom.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: [0.97, 1, 1.05],
      }),
    },
    {
      rotate: bloom.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: ["4deg", "0deg", "-4deg"],
      }),
    },
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: flowerTransform }]}>
        <Sprite name="pixel-sakura" size={size} />
      </Animated.View>
      {petals.map((value, index) => {
        const config = petalConfigs[index]!;
        const petalStyle: Animated.WithAnimatedValue<ViewStyle> = {
          opacity: value.interpolate({
            inputRange: [0, 0.12, 0.7, 1],
            outputRange: [0, 0.95, 0.75, 0],
          }),
          transform: [
            {
              translateX: value.interpolate({
                inputRange: [0, 0.35, 1],
                outputRange: [0, config.dx * 0.35, config.dx],
              }),
            },
            {
              translateY: value.interpolate({
                inputRange: [0, 0.35, 1],
                outputRange: [0, config.dy * 0.2, config.dy],
              }),
            },
            {
              rotate: value.interpolate({
                inputRange: [0, 1],
                outputRange: ["0deg", `${config.rot}deg`],
              }),
            },
          ],
        };
        return (
          <Animated.View key={index} style={[layerStyle(size), petalStyle]} pointerEvents="none">
            <Svg width={size} height={size} viewBox="0 0 24 24">
              <Rect x={10} y={11} width={2} height={4} fill={palette.W} />
              <Rect x={8} y={13} width={2} height={2} fill={palette.W} />
              <Rect x={12} y={13} width={2} height={2} fill={palette.S} />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}

/** Apple: hops with a squash and a pixel glint sweeps across the skin. */
function PixelAppleMotion({ size }: { size: number }) {
  const hop = useRef(new Animated.Value(0)).current;
  const glint = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-apple"]!;

  useLoop(() => {
    hop.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(800),
        Animated.timing(hop, { toValue: 0.15, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(hop, { toValue: 0.42, duration: 230, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(hop, { toValue: 0.68, duration: 210, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(hop, { toValue: 0.84, duration: 110, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(hop, { toValue: 1, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(hop, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1600),
      ]),
    );
  }, [hop]);

  useLoop(() => {
    glint.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(1300),
        Animated.timing(glint, { toValue: 1, duration: 780, easing: Easing.inOut(Easing.cubic), useNativeDriver: NATIVE }),
        Animated.timing(glint, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1900),
      ]),
    );
  }, [glint]);

  const bodyTransform = [
    {
      translateY: hop.interpolate({
        inputRange: [0, 0.15, 0.42, 0.68, 0.84, 1],
        outputRange: [0, 0.4, -3.2, -0.2, 0.5, 0],
      }),
    },
    {
      scaleX: hop.interpolate({
        inputRange: [0, 0.15, 0.42, 0.68, 0.84, 1],
        outputRange: [1, 1.04, 0.98, 1.03, 0.97, 1],
      }),
    },
    {
      scaleY: hop.interpolate({
        inputRange: [0, 0.15, 0.42, 0.68, 0.84, 1],
        outputRange: [1, 0.96, 1.03, 0.97, 1.03, 1],
      }),
    },
  ];
  const glintStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: glint.interpolate({
      inputRange: [0, 0.12, 0.8, 1],
      outputRange: [0, 0.9, 0.5, 0],
    }),
    transform: [
      {
        translateX: glint.interpolate({
          inputRange: [0, 1],
          outputRange: [-3.5, 2.8],
        }),
      },
      {
        translateY: glint.interpolate({
          inputRange: [0, 1],
          outputRange: [-2.6, 3.2],
        }),
      },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: bodyTransform }]}>
        <Sprite name="pixel-apple" size={size} />
      </Animated.View>
      <Animated.View style={[layerStyle(size), glintStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={10} y={12} width={1.5} height={1.5} fill={palette.H} />
          <Rect x={8.5} y={13.5} width={1.5} height={1.5} fill={palette.H} opacity={0.7} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const ROBOT_EYE_COLS = [3, 4, 11, 12] as const;

function robotFace(shift: number, closed: boolean): readonly string[] {
  const rows = PIXEL_DOODLE_ROWS["pixel-robot"].map((row) => [...row]);
  for (const r of [9, 10]) {
    for (const c of [2, 3, 4, 5, 10, 11, 12, 13]) {
      if (rows[r]![c] === "E") rows[r]![c] = "W";
    }
  }
  if (closed) {
    for (const c of ROBOT_EYE_COLS) rows[10]![c] = "E";
  } else {
    for (const r of [9, 10]) {
      for (const c of [3 + shift, 4 + shift, 11 + shift, 12 + shift]) {
        rows[r]![c] = "E";
      }
    }
  }
  return rows.map((row) => row.join(""));
}

/** Robot: glances left and right, blinks, bobs, and its antenna pulses. */
function PixelRobotMotion({ size }: { size: number }) {
  const bob = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const [frame, setFrame] = useState<readonly string[]>(() => robotFace(0, false));
  const u = size / 24;

  useLoop(() => {
    bob.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(bob, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(bob, { toValue: 0, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [bob]);

  useLoop(() => {
    pulse.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 500, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(600),
      ]),
    );
  }, [pulse]);

  useEffect(() => {
    const sequence: { rows: readonly string[]; ms: number }[] = [
      { rows: robotFace(0, false), ms: 1300 },
      { rows: robotFace(-1, false), ms: 700 },
      { rows: robotFace(0, false), ms: 800 },
      { rows: robotFace(1, false), ms: 700 },
      { rows: robotFace(0, false), ms: 900 },
      { rows: robotFace(0, true), ms: 140 },
      { rows: robotFace(0, false), ms: 1200 },
    ];
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let index = 0;
    const tick = () => {
      const step = sequence[index % sequence.length]!;
      index += 1;
      setFrame(step.rows);
      timer = setTimeout(() => {
        if (!cancelled) tick();
      }, step.ms);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const headTransform = [
    {
      translateY: bob.interpolate({
        inputRange: [0, 1],
        outputRange: [0, -0.9],
      }),
    },
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: headTransform }]}>
        <Sprite name="pixel-robot" size={size} rows={frame} />
        <Animated.View
          style={{
            position: "absolute",
            left: 10.5 * u,
            top: 3 * u,
            width: 3 * u,
            height: 1.5 * u,
            backgroundColor: PIXEL_DOODLE_PALETTES["pixel-robot"]!.Y,
            opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
          }}
        />
      </Animated.View>
    </View>
  );
}

const ROCKET_BODY_ROWS = PIXEL_DOODLE_ROWS["pixel-rocket"].map((row, index) =>
  index >= 13 ? "................" : row,
);

const ROCKET_FLAME_FRAMES: readonly (readonly string[])[] = [
  [
    ...Array.from({ length: 13 }, () => "................"),
    "....OOFYYFOO....",
    ".....OFYYFO.....",
    "......OYYO......",
  ],
  [
    ...Array.from({ length: 13 }, () => "................"),
    "....OOFFYYOO....",
    ".....OFYFFO.....",
    "......OYFO......",
  ],
];

/** Rocket: ignition shake, a small lift, flickering flame, and pixel smoke. */
function PixelRocketMotion({ size }: { size: number }) {
  const shake = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(0)).current;
  const smoke = [
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
  ];
  const [flameFrame, setFlameFrame] = useState(0);
  const palette = PIXEL_DOODLE_PALETTES["pixel-rocket"]!;

  useLoop(() => {
    shake.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(900),
        Animated.timing(shake, { toValue: 1, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: -1, duration: 110, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: 0.6, duration: 100, useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: 0, duration: 120, useNativeDriver: NATIVE }),
        Animated.delay(1800),
      ]),
    );
  }, [shake]);

  useLoop(() => {
    lift.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(900),
        Animated.timing(lift, { toValue: 1, duration: 520, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(lift, { toValue: 0, duration: 760, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(1500),
      ]),
    );
  }, [lift]);

  useEffect(() => {
    const timer = setInterval(() => setFlameFrame((value) => (value === 0 ? 1 : 0)), 120);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    smoke.forEach((value) => value.setValue(0));
    const loops = smoke.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(1100 + index * 420),
          Animated.timing(value, { toValue: 1, duration: 1500, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
          Animated.timing(value, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
          Animated.delay(300),
        ]),
      ),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [smoke[0], smoke[1], smoke[2]]);

  const rocketTransform = [
    {
      translateX: shake.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: [-0.5, 0, 0.5],
      }),
    },
    {
      translateY: lift.interpolate({
        inputRange: [0, 1],
        outputRange: [0, -2.6],
      }),
    },
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: rocketTransform }]}>
        <Sprite
          name="pixel-rocket"
          size={size}
          rows={ROCKET_BODY_ROWS}
          overlayRows={ROCKET_FLAME_FRAMES[flameFrame]!}
        />
      </Animated.View>
      {smoke.map((value, index) => (
        <Animated.View
          key={index}
          pointerEvents="none"
          style={{
            position: "absolute",
            left: (5.5 + index * 2) * (size / 24),
            top: 19.5 * (size / 24),
            width: 1.5 * (size / 24),
            height: 1.5 * (size / 24),
            backgroundColor: palette.S,
            opacity: value.interpolate({
              inputRange: [0, 0.15, 0.7, 1],
              outputRange: [0, 0.55, 0.35, 0],
            }),
            transform: [
              {
                translateY: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, -1.5 - index * 0.3],
                }),
              },
              {
                translateX: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, index === 1 ? 1.5 : -1.5],
                }),
              },
            ],
          }}
        />
      ))}
    </View>
  );
}

/** Planet: the sprite floats while its two pixel stars twinkle. */
function PixelPlanetMotion({ size }: { size: number }) {
  const float = useRef(new Animated.Value(0)).current;
  const twinkle = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-planet"]!;

  useLoop(() => {
    float.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(float, { toValue: 1, duration: 2100, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(float, { toValue: 0, duration: 2100, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [float]);

  useLoop(() => {
    twinkle.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(twinkle, { toValue: 1, duration: 600, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(twinkle, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(500),
      ]),
    );
  }, [twinkle]);

  const floatTransform = [
    {
      translateY: float.interpolate({
        inputRange: [0, 1],
        outputRange: [0, -1.6],
      }),
    },
    {
      rotate: float.interpolate({
        inputRange: [0, 1],
        outputRange: ["-2deg", "2deg"],
      }),
    },
  ];
  // Plus-shaped glints laid exactly over the two stars baked into the sprite.
  const star = (x: number, y: number, opacity: Animated.AnimatedInterpolation<number>) => (
    <Animated.View key={`${x}-${y}`} style={[layerStyle(size), { opacity }]} pointerEvents="none">
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Rect x={x} y={y} width={1.5} height={4.5} fill={palette.Y} />
        <Rect x={x - 1.5} y={y + 1.5} width={4.5} height={1.5} fill={palette.Y} />
      </Svg>
    </Animated.View>
  );

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: floatTransform }]}>
        <Sprite name="pixel-planet" size={size} />
        {star(21, 1.5, twinkle.interpolate({ inputRange: [0, 1], outputRange: [0.15, 0.9] }))}
        {star(3, 18, twinkle.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0.15] }))}
      </Animated.View>
    </View>
  );
}

/** Star: rocks and pulses like a twinkling sparkle. */
function PixelStarMotion({ size }: { size: number }) {
  const pulse = useRef(new Animated.Value(0)).current;

  useLoop(() => {
    pulse.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(pulse, { toValue: 0, duration: 1200, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(400),
      ]),
    );
  }, [pulse]);

  const transform = [
    {
      scale: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.94, 1, 1.08] }),
    },
    {
      rotate: pulse.interpolate({ inputRange: [0, 1], outputRange: ["-6deg", "8deg"] }),
    },
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform }]}>
        <Sprite name="pixel-star" size={size} />
      </Animated.View>
    </View>
  );
}

/** Tree: the canopy sways in a breeze while a pixel leaf drifts down. */
function PixelTreeMotion({ size }: { size: number }) {
  const sway = useRef(new Animated.Value(0)).current;
  const fall = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-tree"]!;

  useLoop(() => {
    sway.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(550),
        Animated.timing(sway, { toValue: 1, duration: 240, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: -1, duration: 360, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: 0.5, duration: 280, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(sway, { toValue: 0, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(1400),
      ]),
    );
  }, [sway]);

  useLoop(() => {
    fall.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(900),
        Animated.timing(fall, { toValue: 1, duration: 1900, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(fall, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1300),
      ]),
    );
  }, [fall]);

  const treeTransform = [
    {
      rotate: sway.interpolate({ inputRange: [-1, 0, 1], outputRange: ["-4deg", "0deg", "4deg"] }),
    },
    {
      scaleX: sway.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.98, 1, 1.02] }),
    },
  ];
  const leafStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: fall.interpolate({
      inputRange: [0, 0.1, 0.8, 1],
      outputRange: [0, 0.95, 0.8, 0],
    }),
    transform: [
      {
        translateX: fall.interpolate({
          inputRange: [0, 0.35, 0.7, 1],
          outputRange: [0, 3.5, -1.5, -3],
        }),
      },
      {
        translateY: fall.interpolate({
          inputRange: [0, 1],
          outputRange: [0, 11],
        }),
      },
      {
        rotate: fall.interpolate({
          inputRange: [0, 1],
          outputRange: ["0deg", "120deg"],
        }),
      },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: treeTransform }]}>
        <Sprite name="pixel-tree" size={size} />
      </Animated.View>
      <Animated.View style={[layerStyle(size), leafStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={10.5} y={10.5} width={3} height={1.5} fill={palette.H} />
          <Rect x={12} y={12} width={1.5} height={1.5} fill={palette.W} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Wave: the wave body stays still while foam dashes roll along the crest and spray off. */
function PixelRiverMotion({ size }: { size: number }) {
  const crest = useRef(new Animated.Value(0)).current;
  const slope = useRef(new Animated.Value(0)).current;
  const curl = useRef(new Animated.Value(0)).current;
  const spray = useRef(new Animated.Value(0)).current;
  const spray2 = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-river"]!;

  useLoop(() => {
    crest.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(crest, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(crest, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(450),
      ]),
    );
  }, [crest]);

  useLoop(() => {
    slope.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(700),
        Animated.timing(slope, { toValue: 1, duration: 1300, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(slope, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(650),
      ]),
    );
  }, [slope]);

  useLoop(() => {
    curl.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(350),
        Animated.timing(curl, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(curl, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(400),
      ]),
    );
  }, [curl]);

  useLoop(() => {
    spray.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(spray, { toValue: 1, duration: 1300, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(spray, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(900),
      ]),
    );
  }, [spray]);

  useLoop(() => {
    spray2.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(1350),
        Animated.timing(spray2, { toValue: 1, duration: 1300, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(spray2, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(700),
      ]),
    );
  }, [spray2]);

  const fade = (value: Animated.Value) =>
    value.interpolate({ inputRange: [0, 0.15, 0.7, 1], outputRange: [0, 0.95, 0.75, 0] });

  const crestStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: fade(crest),
    transform: [
      { translateX: crest.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 3.2, 6.4] }) },
      { translateY: crest.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, -1.4, 2.2] }) },
      { rotate: crest.interpolate({ inputRange: [0, 1], outputRange: ["-12deg", "28deg"] }) },
    ],
  };
  const slopeStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: fade(slope),
    transform: [
      { translateX: slope.interpolate({ inputRange: [0, 1], outputRange: [0, 4.5] }) },
      { translateY: slope.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) },
    ],
  };
  const curlStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: fade(curl),
    transform: [
      {
        translateX: curl.interpolate({
          inputRange: [0, 0.35, 0.7, 1],
          outputRange: [0, 1.5, 0, -1.5],
        }),
      },
      {
        translateY: curl.interpolate({
          inputRange: [0, 0.35, 0.7, 1],
          outputRange: [0, 3.5, 6.5, 9],
        }),
      },
    ],
  };
  const sprayStyle = (value: Animated.Value, dx: number, dy: number): Animated.WithAnimatedValue<ViewStyle> => ({
    opacity: fade(value),
    transform: [
      { translateX: value.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
      { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) },
      { scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1.1] }) },
    ],
  });

  return (
    <View style={{ width: size, height: size }}>
      <Sprite name="pixel-river" size={size} />
      <Animated.View style={[layerStyle(size), slopeStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={6} y={7.5} width={1.5} height={1.5} fill={palette.F} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), crestStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={10.5} y={3} width={3} height={1.5} fill={palette.F} />
          <Rect x={12} y={4.5} width={1.5} height={1.5} fill={palette.H} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), curlStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={12} y={7.5} width={1.5} height={3} fill={palette.H} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), sprayStyle(spray, -2.6, -2.8)]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={15} y={3} width={1.5} height={1.5} fill={palette.F} />
          <Rect x={13.5} y={4.5} width={1.5} height={1.5} fill={palette.H} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), sprayStyle(spray2, 2.2, -2.2)]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={16.5} y={6} width={1.5} height={1.5} fill={palette.F} />
          <Rect x={18} y={4.5} width={1.5} height={1.5} fill={palette.H} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Money: the bill floats with a soft wobble while a pixel glint sweeps across. */
function PixelMoneyMotion({ size }: { size: number }) {
  const float = useRef(new Animated.Value(0)).current;
  const glint = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-money"]!;

  useLoop(() => {
    float.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(float, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(float, { toValue: -1, duration: 1700, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(float, { toValue: 0, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [float]);

  useLoop(() => {
    glint.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(1100),
        Animated.timing(glint, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.cubic), useNativeDriver: NATIVE }),
        Animated.timing(glint, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1400),
      ]),
    );
  }, [glint]);

  const bodyTransform = [
    {
      rotate: float.interpolate({ inputRange: [-1, 0, 1], outputRange: ["-3deg", "0deg", "3deg"] }),
    },
    {
      translateY: float.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.8, 0, -0.8] }),
    },
    {
      scale: float.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.99, 1, 1.02] }),
    },
  ];
  const glintStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: glint.interpolate({ inputRange: [0, 0.15, 0.75, 1], outputRange: [0, 0.95, 0.6, 0] }),
    transform: [
      { translateX: glint.interpolate({ inputRange: [0, 1], outputRange: [-4.5, 4.5] }) },
      { translateY: glint.interpolate({ inputRange: [0, 1], outputRange: [1.5, -1.5] }) },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: bodyTransform }]}>
        <Sprite name="pixel-money" size={size} />
      </Animated.View>
      <Animated.View style={[layerStyle(size), glintStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={9} y={10.5} width={1.5} height={3} fill={palette.H} />
          <Rect x={10.5} y={9} width={1.5} height={1.5} fill="#ffffff" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Notebook: the closed book spreads open to a two-page spread, then closes. */
function PixelNotebookMotion({ size }: { size: number }) {
  const [stage, setStage] = useState<0 | 1 | 2 | 3>(0);
  const float = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (ms: number, fn: () => void) => {
      timer = setTimeout(() => {
        if (!cancelled) fn();
      }, ms);
    };
    const cycle = () => {
      setStage(0);
      schedule(800, () => {
        setStage(1);
        schedule(110, () => {
          setStage(2);
          schedule(110, () => {
            setStage(3);
            schedule(1700, () => {
              setStage(2);
              schedule(100, () => {
                setStage(1);
                schedule(100, () => {
                  setStage(0);
                  schedule(480, cycle);
                });
              });
            });
          });
        });
      });
    };
    cycle();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  useLoop(() => {
    float.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(float, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(float, { toValue: 0, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [float]);

  const rows =
    stage === 3
      ? NOTEBOOK_PIXEL_OPEN_ROWS
      : stage === 2
        ? NOTEBOOK_PIXEL_FLIP_ROWS
        : stage === 1
          ? NOTEBOOK_PIXEL_MID_ROWS
          : undefined;
  const transform = [
    {
      translateY: float.interpolate({ inputRange: [0, 1], outputRange: [0, -0.9] }),
    },
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform }]}>
        <Sprite name="pixel-notebook" size={size} rows={rows} />
      </Animated.View>
    </View>
  );
}

/** City: windows glow on and off at different beats while a sky star blinks. */
function PixelCityMotion({ size }: { size: number }) {
  const glowA = useRef(new Animated.Value(0)).current;
  const glowB = useRef(new Animated.Value(0)).current;
  const starTwinkle = useRef(new Animated.Value(0)).current;
  const palette = PIXEL_DOODLE_PALETTES["pixel-city"]!;

  useLoop(() => {
    glowA.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(glowA, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(glowA, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(450),
      ]),
    );
  }, [glowA]);

  useLoop(() => {
    glowB.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(700),
        Animated.timing(glowB, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(glowB, { toValue: 0, duration: 1000, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(500),
      ]),
    );
  }, [glowB]);

  useLoop(() => {
    starTwinkle.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(starTwinkle, { toValue: 1, duration: 550, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(starTwinkle, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.delay(600),
      ]),
    );
  }, [starTwinkle]);

  return (
    <View style={{ width: size, height: size }}>
      <Sprite name="pixel-city" size={size} />
      <Animated.View
        pointerEvents="none"
        style={[
          layerStyle(size),
          { opacity: glowA.interpolate({ inputRange: [0, 1], outputRange: [0, 0.85] }) },
        ]}
      >
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={3} y={12} width={3} height={1.5} fill={palette.Y} />
          <Rect x={18} y={9} width={3} height={1.5} fill={palette.Y} />
          <Rect x={9} y={10.5} width={1.5} height={3} fill={palette.Y} />
        </Svg>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          layerStyle(size),
          { opacity: glowB.interpolate({ inputRange: [0, 1], outputRange: [0, 0.8] }) },
        ]}
      >
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={12} y={13.5} width={1.5} height={3} fill={palette.D} />
          <Rect x={3} y={16.5} width={3} height={1.5} fill={palette.Y} />
          <Rect x={19.5} y={15} width={1.5} height={1.5} fill={palette.Y} />
        </Svg>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          layerStyle(size),
          { opacity: starTwinkle.interpolate({ inputRange: [0, 1], outputRange: [0.15, 0.95] }) },
        ]}
      >
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={3} y={1.5} width={1.5} height={4.5} fill={palette.H} />
          <Rect x={1.5} y={3} width={4.5} height={1.5} fill={palette.H} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** House: the windows glow warmly with a gentle breathing pulse. */
function PixelHouseMotion({ size }: { size: number }) {
  const glow = useRef(new Animated.Value(0)).current;

  useLoop(() => {
    glow.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(glow, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(glow, { toValue: 0, duration: 1600, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
      ]),
    );
  }, [glow]);

  return (
    <View style={{ width: size, height: size }}>
      <Sprite name="pixel-house" size={size} />
      <Animated.View
        pointerEvents="none"
        style={[
          layerStyle(size),
          { opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0, 0.55] }) },
        ]}
      >
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={7.5} y={13.5} width={3} height={3} fill="#ffe9a8" />
          <Rect x={13.5} y={13.5} width={3} height={3} fill="#ffe9a8" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Animated colored pixel bot avatar. */
export function PixelAnimatedDoodle({
  name,
  size,
}: {
  name: PixelDoodleId;
  size: number;
  color?: ColorValue;
}) {
  switch (name) {
    case "pixel-leaf":
      return <PixelLeafMotion size={size} />;
    case "pixel-sakura":
      return <PixelSakuraMotion size={size} />;
    case "pixel-apple":
      return <PixelAppleMotion size={size} />;
    case "pixel-ghost":
      return <PixelGhostMotion size={size} />;
    case "pixel-robot":
      return <PixelRobotMotion size={size} />;
    case "pixel-rocket":
      return <PixelRocketMotion size={size} />;
    case "pixel-planet":
      return <PixelPlanetMotion size={size} />;
    case "pixel-star":
      return <PixelStarMotion size={size} />;
    case "pixel-tree":
      return <PixelTreeMotion size={size} />;
    case "pixel-river":
      return <PixelRiverMotion size={size} />;
    case "pixel-money":
      return <PixelMoneyMotion size={size} />;
    case "pixel-notebook":
      return <PixelNotebookMotion size={size} />;
    case "pixel-city":
      return <PixelCityMotion size={size} />;
    case "pixel-house":
      return <PixelHouseMotion size={size} />;
    default:
      return null;
  }
}
