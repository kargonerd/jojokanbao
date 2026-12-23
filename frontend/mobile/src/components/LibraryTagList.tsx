import { memo } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { mobileTheme } from "../theme/tokens";

export interface LibraryCardTags {
  typeTag?: string;
  themes?: readonly string[];
  labels?: readonly string[];
}

interface TagTone {
  border: string;
  background: string;
  color: string;
}

const NEUTRAL_TONE: TagTone = { border: "#dcd6cd", background: "#f6f3ed", color: "#5b564f" };
const INK_TONE: TagTone = { border: "#c9c3b9", background: "#efece6", color: "#2b2926" };

// Keep tones aligned with Web's .library-badge palette in frontend/web/src/shell/styles.css.
const THEME_BADGE_TONES: Readonly<Record<string, TagTone>> = {
  "马列毛经典": { border: "#e4c1be", background: "#fbf1f0", color: "#8b1a1a" },
  "党史文献": { border: "#d9cbb7", background: "#f7f1e8", color: "#5b4227" },
  "人物传记": { border: "#dec4d2", background: "#f8eff4", color: "#6c2848" },
  "哲学": { border: "#bdd5cf", background: "#eef6f4", color: "#1f5349" },
  "政治经济学": { border: "#c2d4c2", background: "#eef4ee", color: "#2a5230" },
  "文学": { border: "#e2cfb0", background: "#fbf5ea", color: "#7a4c18" },
  "国际外事": { border: "#c2d1e0", background: "#eff4f8", color: "#244a6e" },
};

function badgeTone(label: string, kind: "type" | "theme" | "label", eInk: boolean): TagTone {
  if (eInk) {
    return {
      border: mobileTheme.rule,
      background: mobileTheme.paper,
      color: mobileTheme.ink,
    };
  }
  if (kind === "type") return INK_TONE;
  if (kind === "label") return NEUTRAL_TONE;
  return THEME_BADGE_TONES[label] ?? NEUTRAL_TONE;
}

export const LibraryTagList = memo(function LibraryTagList({
  typeTag,
  types,
  themes,
  labels,
  style,
}: LibraryCardTags & {
  types?: readonly string[];
  style?: StyleProp<ViewStyle>;
}) {
  const theme = mobileTheme;
  const resolvedTypes = types?.length ? types : (typeTag ? [typeTag] : []);
  const resolvedThemes = themes ?? [];
  const resolvedLabels = labels ?? [];

  if (!resolvedTypes.length && !resolvedThemes.length && !resolvedLabels.length) {
    return null;
  }

  return (
    <View style={[styles.row, style]}>
      {resolvedTypes.map((value) => {
        const tone = badgeTone(value, "type", theme.eInk);
        return (
          <Text
            key={`type:${value}`}
            numberOfLines={1}
            style={[
              styles.badge,
              {
                borderColor: tone.border,
                backgroundColor: tone.background,
                color: tone.color,
                fontFamily: theme.sans,
              },
            ]}
          >
            {value}
          </Text>
        );
      })}
      {resolvedThemes.map((value) => {
        const tone = badgeTone(value, "theme", theme.eInk);
        return (
          <Text
            key={`theme:${value}`}
            numberOfLines={1}
            style={[
              styles.badge,
              {
                borderColor: tone.border,
                backgroundColor: tone.background,
                color: tone.color,
                fontFamily: theme.sans,
              },
            ]}
          >
            {value}
          </Text>
        );
      })}
      {resolvedLabels.map((value) => {
        const tone = badgeTone(value, "label", theme.eInk);
        return (
          <Text
            key={`label:${value}`}
            numberOfLines={1}
            style={[
              styles.badge,
              {
                borderColor: tone.border,
                backgroundColor: tone.background,
                color: tone.color,
                fontFamily: theme.sans,
              },
            ]}
          >
            {value}
          </Text>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
  },
  badge: {
    maxWidth: "100%",
    borderWidth: 1,
    paddingHorizontal: 5,
    paddingVertical: 2,
    fontSize: 10,
    lineHeight: 13,
    fontWeight: "600",
  },
});
