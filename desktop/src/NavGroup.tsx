import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { theme } from "./theme";

// A folding menu group, matching the web sidebar: the pointer over the header or its items opens it for a moment,
// a click on the header pins it open or folds it. Height and opacity animate between the two.
const openDelay = 120, closeDelay = 180;
export function NavGroup({ title, open, here, pinned, onToggle, children }: {
  title: string;
  open: boolean;
  here: boolean;
  pinned: boolean;
  onToggle: () => void;
  children: (shown: boolean) => React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [over, setOver] = useState(false);
  const [height, setHeight] = useState(0);
  const [still, setStill] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // After a fold under the pointer, hovering is ignored until the pointer leaves.
  const hush = useRef(false);
  const shown = open || hovered;
  const anim = useRef(new Animated.Value(shown ? 1 : 0)).current;
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (active) setStill(v); }).catch(() => {});
    return () => { active = false; if (timer.current) clearTimeout(timer.current); };
  }, []);
  useEffect(() => {
    if (still) { anim.setValue(shown ? 1 : 0); return; }
    const a = Animated.timing(anim, { toValue: shown ? 1 : 0, duration: shown ? 240 : 200, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [shown, still, anim]);
  const later = (fn: () => void, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  const enter = () => { if (!hush.current) later(() => setHovered(true), openDelay); };
  const leave = () => { later(() => { hush.current = false; setHovered(false); }, closeDelay); };
  const toggle = () => {
    if (open || hovered) { hush.current = true; if (timer.current) clearTimeout(timer.current); setHovered(false); }
    onToggle();
  };
  const turn = anim.interpolate({ inputRange: [0, 1], outputRange: ["-45deg", "45deg"] });
  return (
    <View style={s.group}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title + " 메뉴"}
        accessibilityState={{ expanded: shown }}
        onPress={toggle}
        onHoverIn={() => { setOver(true); enter(); }}
        onHoverOut={() => { setOver(false); leave(); }}
        onFocus={() => setOver(true)}
        onBlur={() => setOver(false)}
        style={[s.head, over && s.headOver]}
      >
        <Text style={[s.headText, here && s.headHere]}>{title}</Text>
        <Animated.View style={[s.chevron, pinned && s.chevronPinned, { transform: [{ rotate: turn }] }]} />
      </Pressable>
      <Animated.View
        style={[s.items, { opacity: anim, height: height ? anim.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) : shown ? undefined : 0 }]}
        pointerEvents={shown ? "auto" : "none"}
        importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
        accessibilityElementsHidden={!shown}
      >
        <View style={s.inner} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
          {React.Children.map(children(shown), (child) =>
            React.isValidElement<{ onHoverIn?: () => void; onHoverOut?: () => void }>(child)
              ? React.cloneElement(child, { onHoverIn: enter, onHoverOut: leave })
              : child)}
        </View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 2 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 5 },
  headOver: { backgroundColor: "#1d3049" },
  headText: { color: "#6f86a0", fontSize: 11, fontWeight: "700" },
  headHere: { color: theme.mint },
  chevron: { width: 6, height: 6, marginRight: 2, borderRightWidth: 1.5, borderBottomWidth: 1.5, borderColor: "#6f86a0" },
  chevronPinned: { borderColor: theme.mint },
  items: { overflow: "hidden" },
  inner: { gap: 4, paddingBottom: 4 },
});
