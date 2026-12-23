import type { ArchivePublicationName, ArchivePublicationSummary, JojoDatasetTags } from "@jojo/content";
import { memo, useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { invalidateMobileDatasetCover, loadMobileDatasetCover } from "../lib/periodicals";
import { mobileTheme } from "../theme/tokens";
import { LibraryTagList, type LibraryCardTags } from "./LibraryTagList";

export const publicationImages: Record<ArchivePublicationName, ImageSourcePropType> = {
  rmrb: require("../../../packages/content/assets/periodicals/people-daily-brand.jpg"),
  ckxx: require("../../../packages/content/assets/periodicals/reference-news-brand.jpg"),
  whb: require("../../../packages/content/assets/periodicals/wen-hui-bao-brand.jpg"),
  jfjb: require("../../../packages/content/assets/periodicals/jiefangjun-bao-brand.jpg"),
  hq: require("../../../packages/content/assets/periodicals/red-flag-brand.jpg"),
  rmhb: require("../../../packages/content/assets/periodicals/china-pictorial-brand.jpg"),
  sjzs: require("../../../packages/content/assets/periodicals/world-affairs-brand.jpg"),
};

export type PeriodicalCardSummary = Omit<ArchivePublicationSummary, "id"> & {
  id: string;
  coverObject?: string;
  coverSha256?: string;
  tags?: JojoDatasetTags;
  yearsLabel?: string;
};

export const PeriodicalCoverCard = memo(function PeriodicalCoverCard({
  publication,
  tags,
  onOpen,
}: {
  publication: PeriodicalCardSummary;
  tags?: LibraryCardTags;
  onOpen: () => void;
}) {
  const theme = mobileTheme;
  const coverObject = publication.coverObject ?? "";
  const [coverUri, setCoverUri] = useState("");
  const [retryToken, setRetryToken] = useState(0);
  const mountedRef = useRef(true);
  const coverObjectRef = useRef(coverObject);
  const failedUrisRef = useRef<Set<string>>(new Set());
  const retriedRef = useRef(false);
  const staticImage = publication.id in publicationImages
    ? publicationImages[publication.id as ArchivePublicationName]
    : undefined;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (coverObjectRef.current !== coverObject) {
      coverObjectRef.current = coverObject;
      failedUrisRef.current.clear();
      retriedRef.current = false;
    }
    setCoverUri("");
    if (!coverObject) {
      return () => { active = false; };
    }
    void loadMobileDatasetCover(coverObject, publication.coverSha256)
      .then((uri) => {
        if (active && uri && !failedUrisRef.current.has(uri)) setCoverUri(uri);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [coverObject, publication.coverSha256, retryToken]);

  function handleCoverError(badUri: string) {
    if (!badUri || !coverObject) return;
    const activeObject = coverObject;
    failedUrisRef.current.add(badUri);
    setCoverUri("");
    if (!retriedRef.current) {
      retriedRef.current = true;
      void invalidateMobileDatasetCover(activeObject).then(() => {
        if (mountedRef.current && coverObjectRef.current === activeObject) {
          setRetryToken((value) => value + 1);
        }
      });
    }
  }

  const imageSource = coverUri ? { uri: coverUri } : staticImage;
  const yearsText = publication.yearsLabel || publication.years;

  return (
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityLabel={`打开${publication.title}`} onPress={onOpen} style={({ pressed }) => [pressed && !IS_EINK_RELEASE && styles.pressed]}>
        <View style={[styles.cover, IS_EINK_RELEASE && styles.eInkCover, { borderColor: theme.rule, backgroundColor: theme.paper }]}>
          {imageSource ? (
            <Image
              source={imageSource}
              resizeMode="cover"
              style={styles.image}
              onError={coverUri ? () => handleCoverError(coverUri) : undefined}
              accessibilityIgnoresInvertColors
            />
          ) : (
            <View style={styles.masthead}>
              <Text style={[styles.mastheadTag, { color: theme.red, fontFamily: theme.sans }]}>{publication.kind}</Text>
              <Text numberOfLines={3} style={[styles.mastheadTitle, { color: theme.ink, fontFamily: theme.serif }]}>{publication.title}</Text>
              {yearsText ? <Text numberOfLines={1} style={[styles.mastheadYears, { color: theme.muted, fontFamily: theme.sans }]}>{yearsText}</Text> : null}
            </View>
          )}
        </View>
        <Text numberOfLines={1} style={[styles.title, { color: theme.ink, fontFamily: theme.serif }]}>{publication.title}</Text>
        <Text numberOfLines={1} style={[styles.subtitle, { color: theme.muted, fontFamily: theme.sans }]}>
          {[publication.kind, yearsText].filter(Boolean).join(" · ")}
        </Text>
        {tags ? <LibraryTagList {...tags} /> : null}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  card: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.82, transform: [{ translateY: -2 }] },
  cover: { width: "100%", aspectRatio: 0.7, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  eInkCover: { filter: "grayscale(1) contrast(1.25)" },
  masthead: { flex: 1, padding: 12, justifyContent: "space-between", alignItems: "center" },
  mastheadTag: { alignSelf: "flex-start", fontSize: 9, fontWeight: "800", letterSpacing: 1 },
  mastheadTitle: { fontSize: 16, lineHeight: 22, fontWeight: "900", textAlign: "center" },
  mastheadYears: { fontSize: 9 },
  title: { marginTop: 8, fontSize: 13, lineHeight: 18, fontWeight: "900" },
  subtitle: { marginTop: 2, fontSize: 9 },
});
