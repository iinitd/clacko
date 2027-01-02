import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, View, type ColorValue, type ViewStyle } from "react-native";
import Svg, { Circle, Ellipse, G, Line, Path, Rect } from "react-native-svg";
import { isPixelDoodle, type AvatarDoodleId, type WorkspaceDoodleId } from "./WorkspaceDoodle";
import { PixelAnimatedDoodle } from "./PixelBotAvatarAnimated";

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

function strokeStyle(color: ColorValue) {
  return {
    stroke: color,
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };
}

function dotStyle(color: ColorValue) {
  return { fill: color };
}

function Part({
  x,
  y,
  span = 8,
  u,
  style,
  pointerEvents,
  children,
}: {
  x: number;
  y: number;
  span?: number;
  u: number;
  style?: Animated.WithAnimatedValue<ViewStyle>;
  pointerEvents?: "none" | "auto" | "box-none" | "box-only";
  children: React.ReactNode;
}) {
  const size = span * u;
  return (
    <Animated.View
      pointerEvents={pointerEvents}
      style={[
        {
          position: "absolute",
          left: (x - span / 2) * u,
          top: (y - span / 2) * u,
          width: size,
          height: size,
        },
        style,
      ]}
    >
      <Svg width={size} height={size} viewBox={`${x - span / 2} ${y - span / 2} ${span} ${span}`}>
        {children}
      </Svg>
    </Animated.View>
  );
}

/** Wind catches the leaf in a short rustle, with a gust line sweeping past. */
function LeafMotion({ size, color }: { size: number; color: ColorValue }) {
  const sway = useRef(new Animated.Value(0)).current;
  const gust = useRef(new Animated.Value(0)).current;
  const stroke = strokeStyle(color);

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
        outputRange: ["-12deg", "0deg", "12deg"],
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
      outputRange: [0, 0.85, 0.7, 0],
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
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Ellipse cx="12.5" cy="12" rx="8.5" ry="5.2" transform="rotate(-38 12.5 12)" {...stroke} />
          <Path d="M5.8 17.2L3.8 20M7.2 16L17.8 7.4" {...stroke} />
          <Path d="M10.4 13.3l3.4.1M12.8 11.2l.1-3.3" {...stroke} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), gustStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M2.2 13.6c2.4-1 4.8-.6 6.3.7" {...stroke} strokeWidth={1.25} strokeOpacity={0.7} />
          <Path d="M3.8 16.4c1.6-.6 3.1-.4 4.2.4" {...stroke} strokeWidth={1.1} strokeOpacity={0.5} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Cherry blossom sways a little while three petals loosen and drift away. */
function SakuraMotion({ size, color }: { size: number; color: ColorValue }) {
  const bloom = useRef(new Animated.Value(0)).current;
  const petals = [useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current];
  const stroke = strokeStyle(color);
  const dot = dotStyle(color);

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
        <Svg width={size} height={size} viewBox="0 0 24 24">
          {[0, 72, 144, 216, 288].map((degrees) => (
            <G key={degrees} transform={`rotate(${degrees} 12 12)`}>
              <Path
                d="M12 11.5C10.4 9.2 10.2 6.4 12 4.6c1.8 1.8 1.6 4.6 0 6.9z"
                {...stroke}
              />
            </G>
          ))}
          <Circle cx="12" cy="12" r="1.3" {...dot} />
        </Svg>
      </Animated.View>
      {petals.map((value, index) => {
        const config = petalConfigs[index]!;
        const petalStyle: Animated.WithAnimatedValue<ViewStyle> = {
          opacity: value.interpolate({
            inputRange: [0, 0.12, 0.7, 1],
            outputRange: [0, 0.9, 0.75, 0],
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
              <Path
                d="M12 11.2c-1.3-1.1-1.5-2.7 0-4 1.5 1.3 1.3 2.9 0 4z"
                fill={color}
                fillOpacity={0.8}
              />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}

/** The apple takes a small hop, its leaf rocks, and a highlight glints across. */
function AppleMotion({ size, color }: { size: number; color: ColorValue }) {
  const hop = useRef(new Animated.Value(0)).current;
  const leaf = useRef(new Animated.Value(0)).current;
  const glint = useRef(new Animated.Value(0)).current;
  const stroke = strokeStyle(color);

  useEffect(() => {
    hop.setValue(0);
    leaf.setValue(0);
    glint.setValue(0);
    const hopLoop = Animated.loop(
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
    const leafLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(880),
        Animated.timing(leaf, { toValue: 1, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(leaf, { toValue: -0.7, duration: 180, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(leaf, { toValue: 0.4, duration: 160, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
        Animated.timing(leaf, { toValue: 0, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(2100),
      ]),
    );
    const glintLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(1300),
        Animated.timing(glint, { toValue: 1, duration: 780, easing: Easing.inOut(Easing.cubic), useNativeDriver: NATIVE }),
        Animated.timing(glint, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(1900),
      ]),
    );
    hopLoop.start();
    leafLoop.start();
    glintLoop.start();
    return () => {
      hopLoop.stop();
      leafLoop.stop();
      glintLoop.stop();
    };
  }, [glint, hop, leaf]);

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
  const leafTransform = [
    {
      rotate: leaf.interpolate({
        inputRange: [-0.7, 0, 1],
        outputRange: ["-8deg", "0deg", "10deg"],
      }),
    },
  ];
  const glintStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: glint.interpolate({
      inputRange: [0, 0.12, 0.8, 1],
      outputRange: [0, 0.85, 0.5, 0],
    }),
    transform: [
      {
        translateX: glint.interpolate({
          inputRange: [0, 1],
          outputRange: [-2.6, 2.2],
        }),
      },
      {
        translateY: glint.interpolate({
          inputRange: [0, 1],
          outputRange: [-1.6, 2.4],
        }),
      },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: bodyTransform }]}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M12 7.5c-1.8-1.2-4.8-.8-6 1.3-1.5 2.6-.7 6.7 1.2 9.1 1 1.2 2.3 1.7 3.5 1.2.9-.4 1.7-.4 2.6 0 1.2.5 2.5 0 3.5-1.2 1.9-2.4 2.7-6.5 1.2-9.1-1.2-2.1-4.2-2.5-6-1.3z"
            {...stroke}
          />
          <Path d="M12 7.5c0-1.8.8-3.2 2.2-4" {...stroke} />
          <Path d="M8.5 10.2c-.5 1-.6 2.2-.3 3.4" {...stroke} />
        </Svg>
        <Animated.View style={[layerStyle(size), { transform: leafTransform }]}>
          <Svg width={size} height={size} viewBox="0 0 24 24">
            <Path d="M13.4 5.4c1.8-.7 3.2-.1 3.8 1.1-1.4.6-2.9.4-3.9-.4" {...stroke} />
          </Svg>
        </Animated.View>
        <Animated.View style={[layerStyle(size), glintStyle]} pointerEvents="none">
          <Svg width={size} height={size} viewBox="0 0 24 24">
            <Path d="M10.4 11.1c-.35.8-.45 1.7-.3 2.7" {...stroke} strokeWidth={1.3} strokeOpacity={0.55} />
          </Svg>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** A ghost drifts in, puffs up for a little “boo”, then settles back down. */
function GhostMotion({ size, color }: { size: number; color: ColorValue }) {
  const phase = useRef(new Animated.Value(0)).current;
  const blink = useRef(new Animated.Value(0)).current;
  const u = size / 24;
  const stroke = strokeStyle(color);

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

  useLoop(() => {
    blink.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(1750),
        Animated.timing(blink, { toValue: 1, duration: 70, useNativeDriver: NATIVE }),
        Animated.timing(blink, { toValue: 0, duration: 90, useNativeDriver: NATIVE }),
        Animated.delay(520),
        Animated.timing(blink, { toValue: 1, duration: 70, useNativeDriver: NATIVE }),
        Animated.timing(blink, { toValue: 0, duration: 90, useNativeDriver: NATIVE }),
        Animated.delay(1750),
      ]),
    );
  }, [blink]);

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
  const mouthScale = phase.interpolate({
    inputRange: [0, 0.25, 0.6, 0.85, 1],
    outputRange: [1, 1, 1.05, 1, 1],
  });
  const eyeScaleY = blink.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.12],
  });
  const eyeW = u * 1.8;
  const eyeBase: ViewStyle = {
    position: "absolute",
    width: eyeW,
    height: eyeW,
    borderRadius: eyeW / 2,
    backgroundColor: color,
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { opacity: bodyOpacity, transform: bodyTransform }]}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M5.5 20v-8.5a6.5 6.5 0 0 1 13 0V20l-2.2-1.8-2.2 1.8-2.2-1.8-2.2 1.8-2.2-1.8z"
            {...stroke}
          />
        </Svg>
        <Animated.View
          style={[
            eyeBase,
            {
              left: 9.5 * u - eyeW / 2,
              top: 11.8 * u - eyeW / 2,
              transform: [{ scaleY: eyeScaleY }],
            },
          ]}
        />
        <Animated.View
          style={[
            eyeBase,
            {
              left: 14.5 * u - eyeW / 2,
              top: 11.8 * u - eyeW / 2,
              transform: [{ scaleY: eyeScaleY }],
            },
          ]}
        />
        <Part
          x={12}
          y={14.6}
          span={8}
          u={u}
          style={{ transform: [{ scale: mouthScale }] }}
        >
          <Circle cx="12" cy="14.6" r="1.2" {...stroke} />
        </Part>
      </Animated.View>
    </View>
  );
}

/** The robot scans the room left and right, blinks, and its antenna pings. */
function RobotMotion({ size, color }: { size: number; color: ColorValue }) {
  const scan = useRef(new Animated.Value(0)).current;
  const blink = useRef(new Animated.Value(0)).current;
  const ping = useRef(new Animated.Value(0)).current;
  const wave = useRef(new Animated.Value(0)).current;
  const u = size / 24;
  const stroke = strokeStyle(color);
  const dot = dotStyle(color);

  useLoop(() => {
    scan.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(scan, { toValue: -1, duration: 280, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(620),
        Animated.timing(scan, { toValue: 1, duration: 520, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(620),
        Animated.timing(scan, { toValue: 0, duration: 280, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(900),
      ]),
    );
  }, [scan]);

  useLoop(() => {
    blink.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(1200),
        Animated.timing(blink, { toValue: 1, duration: 70, useNativeDriver: NATIVE }),
        Animated.timing(blink, { toValue: 0, duration: 90, useNativeDriver: NATIVE }),
        Animated.delay(1650),
      ]),
    );
  }, [blink]);

  useLoop(() => {
    ping.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(250),
        Animated.timing(ping, { toValue: 1, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(ping, { toValue: 0, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(900),
      ]),
    );
  }, [ping]);

  useLoop(() => {
    wave.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(250),
        Animated.timing(wave, { toValue: 1, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE }),
        Animated.timing(wave, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
        Animated.delay(750),
      ]),
    );
  }, [wave]);

  const eyeW = u * 2.15;
  const eyeBase: ViewStyle = {
    position: "absolute",
    width: eyeW,
    height: eyeW,
    borderRadius: eyeW / 2,
    backgroundColor: color,
  };
  const headTransform = [
    {
      translateY: ping.interpolate({
        inputRange: [0, 0.5, 1],
        outputRange: [0, -0.15, -0.65],
      }),
    },
  ];
  const antennaTransform = [
    {
      scale: ping.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 1.65],
      }),
    },
  ];
  const antennaOpacity = ping.interpolate({
    inputRange: [0, 0.55, 1],
    outputRange: [1, 1, 0.75],
  });
  const waveStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: wave.interpolate({
      inputRange: [0, 0.08, 1],
      outputRange: [0, 0.9, 0],
    }),
    transform: [
      {
        scale: wave.interpolate({
          inputRange: [0, 1],
          outputRange: [0.7, 2.5],
        }),
      },
    ],
  };

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), { transform: headTransform }]}>
        <View style={layerStyle(size)}>
          <Svg width={size} height={size} viewBox="0 0 24 24">
            <Line x1="12" y1="2.8" x2="12" y2="5.3" {...stroke} />
            <Rect x="5" y="6.5" width="14" height="11" rx="3.5" {...stroke} />
            <Line x1="3.8" y1="11.5" x2="5" y2="11.5" {...stroke} />
            <Line x1="19" y1="11.5" x2="20.2" y2="11.5" {...stroke} />
          </Svg>
        </View>
        <Animated.View
          style={[
            eyeBase,
            {
              left: 9.5 * u - eyeW / 2,
              top: 11.2 * u - eyeW / 2,
              transform: [
                { translateX: scan.interpolate({ inputRange: [-1, 0, 1], outputRange: [-1.35 * u, 0, 1.35 * u] }) },
                { scaleY: blink.interpolate({ inputRange: [0, 1], outputRange: [1, 0.12] }) },
              ],
            },
          ]}
        />
        <Animated.View
          style={[
            eyeBase,
            {
              left: 14.5 * u - eyeW / 2,
              top: 11.2 * u - eyeW / 2,
              transform: [
                { translateX: scan.interpolate({ inputRange: [-1, 0, 1], outputRange: [-1.35 * u, 0, 1.35 * u] }) },
                { scaleY: blink.interpolate({ inputRange: [0, 1], outputRange: [1, 0.12] }) },
              ],
            },
          ]}
        />
        <Part x={12} y={14.7} span={10} u={u}>
          <Path
            d="M9.3 14.3c1.3 2 4.1 2 5.4 0"
            {...stroke}
            strokeWidth={1.5}
          />
        </Part>
        <Part
          x={12}
          y={2.4}
          span={8}
          u={u}
          style={waveStyle}
          pointerEvents="none"
        >
          <Circle
            cx="12"
            cy="2.4"
            r="1.15"
            fill="none"
            stroke={color}
            strokeWidth={1.1}
          />
        </Part>
        <Part
          x={12}
          y={2.4}
          span={6}
          u={u}
          style={{ opacity: antennaOpacity, transform: antennaTransform }}
        >
          <Circle cx="12" cy="2.4" r="0.9" {...dot} />
        </Part>
      </Animated.View>
    </View>
  );
}

function RocketMotion({ size, color }: { size: number; color: ColorValue }) {
  const power = useRef(new Animated.Value(0)).current;
  const shake = useRef(new Animated.Value(0)).current;
  const flicker = useRef(new Animated.Value(0)).current;
  const stroke = strokeStyle(color);

  useLoop(() => {
    power.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.delay(180),
        Animated.timing(power, { toValue: 0.2, duration: 420, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(420),
        Animated.timing(power, { toValue: 1, duration: 240, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.delay(230),
        Animated.timing(power, { toValue: 2, duration: 880, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(power, { toValue: 3, duration: 380, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(power, { toValue: 0, duration: 0, useNativeDriver: NATIVE }),
      ]),
    );
  }, [power]);

  useLoop(() => {
    shake.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(shake, { toValue: 1, duration: 70, useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: -1, duration: 110, useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: 0.8, duration: 90, useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: -0.6, duration: 90, useNativeDriver: NATIVE }),
        Animated.timing(shake, { toValue: 0, duration: 100, useNativeDriver: NATIVE }),
      ]),
    );
  }, [shake]);

  useLoop(() => {
    flicker.setValue(0);
    return Animated.loop(
      Animated.sequence([
        Animated.timing(flicker, { toValue: 1, duration: 110, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(flicker, { toValue: 0, duration: 140, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
      ]),
    );
  }, [flicker]);

  const shakeMask = power.interpolate({
    inputRange: [0, 0.88, 1, 1.8, 2.25, 3],
    outputRange: [0, 0, 1, 1, 0.3, 0],
  });
  const shakeX = Animated.multiply(shake, shakeMask);
  const rocketOpacity = power.interpolate({
    inputRange: [0, 0.08, 2.45, 3],
    outputRange: [0, 1, 1, 0],
  });
  const rocketTransform = [
    {
      translateY: power.interpolate({
        inputRange: [0, 0.8, 1, 1.8, 2, 3],
        outputRange: [0, 0, 0.5, 0, -5, -16],
      }),
    },
    {
      translateX: shakeX.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: [-0.9, 0, 0.9],
      }),
    },
    {
      rotate: shakeX.interpolate({
        inputRange: [-1, 0, 1],
        outputRange: ["-2.2deg", "0deg", "2.2deg"],
      }),
    },
  ];
  const flameStyle: Animated.WithAnimatedValue<ViewStyle> = {
    opacity: Animated.multiply(
      power.interpolate({
        inputRange: [0, 0.22, 0.9, 1.02, 2.4, 3],
        outputRange: [0, 0, 0, 1, 1, 0],
      }),
      flicker.interpolate({
        inputRange: [0, 1],
        outputRange: [0.65, 1],
      }),
    ),
    transform: [
      {
        scaleY: flicker.interpolate({
          inputRange: [0, 1],
          outputRange: [0.72, 1.28],
        }),
      },
    ],
  };
  const smokeStyle = (offset: number): Animated.WithAnimatedValue<ViewStyle> => ({
    opacity: power.interpolate({
      inputRange: [1, 1.16, 1.8, 2.35, 3],
      outputRange: [0, 0.5, 0.36, 0, 0],
    }),
    transform: [
      {
        translateY: power.interpolate({
          inputRange: [1, 1.2, 2, 2.5, 3],
          outputRange: [0, 0.6, 3.2, 4.2, 6],
        }),
      },
      {
        translateX: power.interpolate({
          inputRange: [1, 2.2, 3],
          outputRange: [0, offset, offset * 1.4],
        }),
      },
      {
        scale: power.interpolate({
          inputRange: [1, 2, 3],
          outputRange: [0.5, 1.25, 1.5],
        }),
      },
    ],
  });

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[layerStyle(size), flameStyle]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M10.4 17.5c.4 1.9 1.1 2.9 1.6 4 .5-1.1 1.2-2.1 1.6-4z" fill={color} fillOpacity={0.75} />
        </Svg>
      </Animated.View>
      <Animated.View
        style={[layerStyle(size), { opacity: rocketOpacity, transform: rocketTransform }]}
      >
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M12 3c2.8 2 4.2 5 4.2 8.5l2.3 2.4h-3.1V17H8.6v-3.1H5.5l2.3-2.4C7.8 8 9.2 5 12 3z"
            {...stroke}
          />
          <Circle cx="12" cy="10" r="1.7" {...stroke} />
          <Path d="M10.2 17.2c0 2 1 3 1.8 3.8.8-.8 1.8-1.8 1.8-3.8" {...stroke} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), smokeStyle(-2.6)]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="10.6" cy="20.2" r="1.5" fill={color} fillOpacity={0.35} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layerStyle(size), smokeStyle(2.6)]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="13.4" cy="20.2" r="1.3" fill={color} fillOpacity={0.28} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** A small moon circles the planet while the distant stars twinkle in turn. */
function PlanetMotion({ size, color }: { size: number; color: ColorValue }) {
  const orbit = useRef(new Animated.Value(0)).current;
  const twinkles = [useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current];
  const u = size / 24;
  const stroke = strokeStyle(color);
  const dot = dotStyle(color);

  useLoop(() => {
    orbit.setValue(0);
    return Animated.loop(
      Animated.timing(orbit, {
        toValue: 1,
        duration: 5400,
        easing: Easing.linear,
        useNativeDriver: NATIVE,
      }),
    );
  }, [orbit]);

  useEffect(() => {
    const loops = twinkles.map((value, index) => {
      value.setValue(0);
      return Animated.loop(
        Animated.sequence([
          Animated.delay(index === 0 ? 200 : 1100),
          Animated.timing(value, { toValue: 1, duration: 520, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
          Animated.timing(value, { toValue: 0, duration: 640, easing: Easing.inOut(Easing.sin), useNativeDriver: NATIVE }),
          Animated.delay(1500 + index * 600),
        ]),
      );
    });
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twinkles[0], twinkles[1]]);

  const orbitTransform = [
    {
      rotate: orbit.interpolate({
        inputRange: [0, 1],
        outputRange: ["0deg", "360deg"],
      }),
    },
  ];
  const starW = u * 1.6;
  const starStyle = (value: Animated.Value, left: number, top: number): Animated.WithAnimatedValue<ViewStyle> => ({
    position: "absolute",
    left: left * u - starW / 2,
    top: top * u - starW / 2,
    width: starW,
    height: starW,
    borderRadius: starW / 2,
    backgroundColor: color,
    opacity: value.interpolate({
      inputRange: [0, 1],
      outputRange: [0.25, 1],
    }),
    transform: [
      {
        scale: value.interpolate({
          inputRange: [0, 1],
          outputRange: [0.65, 1.35],
        }),
      },
    ],
  });

  return (
    <View style={{ width: size, height: size }}>
      <View style={layerStyle(size)}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="5.2" {...stroke} />
          <Ellipse cx="12" cy="12" rx="9.5" ry="3" transform="rotate(-25 12 12)" {...stroke} />
        </Svg>
      </View>
      <Animated.View style={[layerStyle(size), { transform: orbitTransform }]} pointerEvents="none">
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="19.6" cy="12" r="1.15" {...dot} />
        </Svg>
      </Animated.View>
      <Animated.View style={starStyle(twinkles[0]!, 4.8, 5.2)} pointerEvents="none" />
      <Animated.View style={starStyle(twinkles[1]!, 19.4, 6.4)} pointerEvents="none" />
    </View>
  );
}

/** Animated version of a bot avatar: each doodle plays its own signature loop. */
export function AnimatedBotDoodle({
  name,
  size,
  color,
}: {
  name: AvatarDoodleId;
  size: number;
  color: ColorValue;
}) {
  if (isPixelDoodle(name)) {
    return <PixelAnimatedDoodle name={name} size={size} color={color} />;
  }
  switch (name as WorkspaceDoodleId) {
    case "leaf":
      return <LeafMotion size={size} color={color} />;
    case "sakura":
      return <SakuraMotion size={size} color={color} />;
    case "apple":
      return <AppleMotion size={size} color={color} />;
    case "ghost":
      return <GhostMotion size={size} color={color} />;
    case "robot":
      return <RobotMotion size={size} color={color} />;
    case "rocket":
      return <RocketMotion size={size} color={color} />;
    case "planet":
      return <PlanetMotion size={size} color={color} />;
    default:
      return null;
  }
}
