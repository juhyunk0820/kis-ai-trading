import { theme } from "./theme";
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
  const [focused, setFocused] = React.useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={children}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      onAccessibilityTap={disabled ? undefined : onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        s.btn,
        secondary && s.btnSecondary,
        focused && s.focused,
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
    backgroundColor: theme.mint,
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 36,
    borderWidth: 1,
    borderColor: theme.mint,
    borderRadius: 5,
    justifyContent: "center",
  },
  btnSecondary: { backgroundColor: theme.button, borderColor: theme.buttonBorder },
  focused: { borderColor: theme.focus },
  btnText: { fontSize: 14, color: theme.onMint, fontWeight: "700" },
  btnSecondaryText: { color: theme.buttonText },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.5 },
  box: { padding: 17, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.border, borderRadius: 8, gap: 7 },
  h3: { color: theme.text, fontSize: 18, fontWeight: "700", marginBottom: 5 },
});
