import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export function Button({
  children,
  onPress,
  secondary = false,
  disabled = false,
  selected,
}: {
  children: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.btn,
        secondary && s.btnSecondary,
        disabled && s.disabled,
        pressed && s.pressed,
      ]}
    >
      <Text style={[s.btnText, secondary && s.btnSecondaryText]}>
        {children}
      </Text>
    </Pressable>
  );
}
export function Box({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <View style={s.box}>
      <Text accessibilityRole="header" style={s.h3}>
        {title}
      </Text>
      {children}
    </View>
  );
}
const s = StyleSheet.create({
  btn: {
    alignSelf: "flex-start",
    backgroundColor: "#91ddc2",
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 36,
    borderWidth: 1,
    borderColor: "#72bca6",
    borderRadius: 5,
    justifyContent: "center",
  },
  btnSecondary: { backgroundColor: "#f0f6f3", borderColor: "#9cb8b0" },
  btnText: { fontSize: 14, color: "#123e36", fontWeight: "700" },
  btnSecondaryText: { color: "#1e5046" },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.5 },
  box: { padding: 17, backgroundColor: "#f4f7f5", borderRadius: 7, gap: 7 },
  h3: { color: "#142d3a", fontSize: 18, fontWeight: "700", marginBottom: 5 },
});
