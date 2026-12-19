import { resolveDatasetTags, type NormalizedDatasetTags } from "./catalog-tags";
import type {
  JojoCatalogEntry,
  JojoDatasetCapabilities,
  JojoDatasetTags,
  JojoThemeTag,
} from "./types";

export interface StarterDatasetCuration {
  tags?: JojoDatasetTags;
  yearsLabel?: string;
  yearRange?: [number, number | null];
  description?: string;
  sortWeight?: number;
  capabilities?: JojoDatasetCapabilities;
}

function bookCuration(
  themes: JojoThemeTag[],
  extra: Omit<StarterDatasetCuration, "tags"> & {
    types?: JojoDatasetTags["types"];
    labels?: string[];
  } = {},
): StarterDatasetCuration {
  const { types, labels, ...rest } = extra;
  return {
    ...rest,
    tags: {
      ...(types?.length ? { types } : {}),
      themes,
      ...(labels?.length ? { labels } : {}),
    },
  };
}

/**
 * Fallback starter metadata used until `catalog.jox` carries curated tags/descriptions
 * from `tools/catalog-curation.json`. Explicit fields on a catalog entry win.
 */
export const STARTER_DATASET_CURATION: Readonly<Record<string, StarterDatasetCuration>> = {
  rmrb: {
    yearsLabel: "1946–2026",
    yearRange: [1946, 2026],
    sortWeight: 100,
    tags: { types: ["报纸"] },
    capabilities: { pdf: true, text: true, search: true, ai: true },
  },
  ckxx: {
    yearsLabel: "1957–2000",
    yearRange: [1957, 2000],
    sortWeight: 95,
    tags: { types: ["报纸"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  whb: {
    yearsLabel: "1938–1999",
    yearRange: [1938, 1999],
    sortWeight: 92,
    tags: { types: ["报纸"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  jfjb: {
    yearsLabel: "1956–2014",
    yearRange: [1956, 2014],
    sortWeight: 91,
    tags: { types: ["报纸"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  hq: {
    yearsLabel: "1958–1988",
    yearRange: [1958, 1988],
    sortWeight: 90,
    tags: { types: ["期刊"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  rmhb: {
    yearsLabel: "1950–2000",
    yearRange: [1950, 2000],
    sortWeight: 85,
    tags: { types: ["期刊"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  sjzs: {
    yearsLabel: "1934–1999",
    yearRange: [1934, 1999],
    sortWeight: 80,
    tags: { types: ["期刊"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },

  "1844-nian-jing-ji-xue-zhe-xue-shou-gao": bookCuration(["哲学"]),
  "1848-nian-zhi-1850-nian-de-fa-lan-xi-jie-ji-dou-zheng": bookCuration(["马列毛经典"]),
  "bian-zheng-wei-wu-zhu-yi-li-shi-wei-wu-zhu-yi": bookCuration(["哲学"]),
  "chen-yong-gui-chuan": bookCuration(["人物传记"]),
  "da-zhong-zhe-xue": bookCuration(["哲学"]),
  "de-yi-zhi-yi-shi-xing-tai-jie-xuan-ben": bookCuration(["哲学"]),
  "di-qiu-de-hong-piao-dai": bookCuration(["文学"]),
  "di-guo-zhu-yi-shi-zi-ben-zhu-yi-de-zui-gao-jie-duan": bookCuration(["政治经济学"]),
  "fa-lan-xi-nei-zhan": bookCuration(["马列毛经典"]),
  "fan-du-lin-lun": bookCuration(["哲学"]),
  "ge-da-gang-ling-pi-pan": bookCuration(["马列毛经典"]),
  "ge-ming-zao-fan-nian-dai-shang-hai-wen-ge-yun-dong-shi-gao": bookCuration(["党史文献"]),
  "gong-zi-jia-ge-he-li-run": bookCuration(["政治经济学"]),
  "gong-chan-dang-xuan-yan-ji-nian-ban": bookCuration(["马列毛经典"]),
  "gong-chan-zhu-yi-yun-dong-zhong-de-zuo-pai-you-zhi-bing": bookCuration(["马列毛经典"]),
  "gong-he-guo-de-li-cheng": bookCuration(["党史文献"]),
  "gu-yong-lao-dong-yu-zi-ben": bookCuration(["政治经济学"]),
  "guan-yu-guo-ji-gong-chan-zhu-yi-yun-dong-zong-lu-xian-de-lun-zhan": bookCuration(["党史文献"]),
  "guo-jia-yu-ge-ming": bookCuration(["马列毛经典"]),
  "hong-xing-zhao-yao-zhong-guo": bookCuration(["人物传记"]),
  "jia-ting-si-you-zhi-he-guo-jia-de-qi-yuan": bookCuration(["马列毛经典"]),
  "ju-ren-de-bei-ying": bookCuration(["人物传记"]),
  "lan-tai-gao-cun": bookCuration(["党史文献"]),
  "lian-gong-bu-dang-shi-jian-ming-jiao-cheng": bookCuration(["党史文献"]),
  "lie-ning-lun-xin-jing-ji-zheng-ce": bookCuration(["政治经济学"]),
  "lie-ning-xuan-ji": bookCuration(["马列毛经典"]),
  "lu-xun-quan-ji": bookCuration(["文学"]),
  "lu-de-wei-xi-fei-er-ba-ha-he-de-guo-gu-dian-zhe-xue-de-zhong-jie": bookCuration(["哲学"]),
  "lu-yi-bo-na-ba-de-wu-yue-shi-ba-ri": bookCuration(["马列毛经典"]),
  "lun-ge-ren-zai-li-shi-shang-de-zuo-yong-wen-ti": bookCuration(["哲学"]),
  "lun-guo-jia": bookCuration(["马列毛经典"]),
  "lun-ma-ke-si-en-ge-si-ji-ma-ke-si-zhu-yi": bookCuration(["马列毛经典"]),
  "ma-ke-si-en-ge-si-quan-ji": bookCuration(["马列毛经典"]),
  "ma-ke-si-en-ge-si-wen-ji": bookCuration(["马列毛经典"]),
  "ma-ke-si-en-ge-si-xuan-ji": bookCuration(["马列毛经典"]),
  "ma-ke-si-zhu-yi-de-san-ge-lai-yuan-he-san-ge-zu-cheng-bu-fen": bookCuration(["马列毛经典"]),
  "man-chang-de-ge-ming": bookCuration(["党史文献"]),
  "mao-ze-dong-chuan": bookCuration(["人物传记"]),
  "mao-ze-dong-du-she-hui-zhu-yi-zheng-zhi-jing-ji-xue-pi-zhu-he-tan-hua": bookCuration(["政治经济学"]),
  "mao-ze-dong-nian-pu": bookCuration(["人物传记", "党史文献"]),
  "mao-ze-dong-shi-ci-quan-bian-jian-shang": bookCuration(["文学"]),
  "mao-ze-dong-shi-ci-xin-shang-da-zi-ben": bookCuration(["文学"]),
  "mao-ze-dong-si-xiang-wan-sui-1-1913-1943-xuan-ji-1-5-he-bing-ban": bookCuration(["马列毛经典"]),
  "mao-ze-dong-wen-ji": bookCuration(["马列毛经典"]),
  "mao-ze-dong-xuan-ji": bookCuration(["马列毛经典"]),
  "mao-ze-dong-zi-zhuan-dian-cang-ban": bookCuration(["人物传记"]),
  "mao-ze-dong-zi-shu": bookCuration(["人物传记"]),
  "mao-zhu-xi-dui-ma-ke-si-zhu-yi-zhe-xue-de-zhu-yao-gong-xian": bookCuration(["哲学"]),
  "qi-ben-yu-hui-yi-lu": bookCuration(["人物传记"]),
  "qing-hua-kuai-da-fu": bookCuration(["人物传记"]),
  "she-hui-min-zhu-dang-zai-min-zhu-ge-ming-zhong-de-liang-zhong-ce-l-e": bookCuration(["马列毛经典"]),
  "she-hui-zhu-yi-cong-kong-xiang-dao-ke-xue-de-fa-zhan": bookCuration(["马列毛经典"]),
  "she-hui-zhu-yi-zheng-zhi-jing-ji-xue-1976-wei-ding-gao-di-er-ban": bookCuration(["政治经济学"]),
  "shui-shi-zui-ke-ai-de-ren": bookCuration(["文学"]),
  "shen-me-shi-wei-wu-lun-shen-me-shi-wei-xin-lun": bookCuration(["哲学"]),
  "shen-sheng-jia-zu": bookCuration(["哲学"]),
  "sheng-yu-jia-zhi-li-lun-zi-ben-lun-di-si-juan": bookCuration(["政治经济学"]),
  "shi-nian-fei-meng-huang-jin-hai-hui-yi-lu-xiu-ding-ban": bookCuration(["人物传记"]),
  "shi-nian-lun-zhan": bookCuration(["党史文献"]),
  "shi-jian-lun": bookCuration(["哲学"]),
  "su-lian-she-hui-zhu-yi-jing-ji-wen-ti": bookCuration(["政治经济学"]),
  "wei-wu-zhu-yi-he-jing-yan-pi-pan-zhu-yi": bookCuration(["哲学"]),
  "xi-fang-zhe-xue-jian-shi": bookCuration(["哲学"]),
  "xin-qing-nian-yuan-ban": bookCuration(["党史文献", "文学"], {
    yearsLabel: "1915 — 1926",
    yearRange: [1915, 1926],
  }),
  "ying-guo-gong-ren-jie-ji-zhuang-kuang": bookCuration(["政治经济学"]),
  "zen-me-ban": bookCuration(["马列毛经典"]),
  "zhang-chun-qiao-yu-zhong-jia-shu": bookCuration(["人物传记"]),
  "zhe-xue-de-pin-kun": bookCuration(["哲学"]),
  "zhe-xue-yu-sheng-huo": bookCuration(["哲学"]),
  "zheng-zhi-jing-ji-xue-gai-lun": bookCuration(["政治经济学"]),
  "zheng-zhi-jing-ji-xue-pi-pan": bookCuration(["政治经济学"]),
  "zhou-en-lai-xuan-ji-shang-xia-juan": bookCuration(["党史文献"]),
  "zi-ben-lun-ji-nian-ban": bookCuration(["政治经济学"]),
  "zi-ran-bian-zheng-fa": bookCuration(["哲学"]),
};

export function getStarterDatasetCuration(datasetId?: string): StarterDatasetCuration | undefined {
  if (!datasetId) return undefined;
  const direct = STARTER_DATASET_CURATION[datasetId];
  if (direct) return direct;
  if (datasetId.startsWith("news-")) {
    return {
      tags: {
        types: ["报纸"],
      },
    };
  }
  return undefined;
}

export function mergeDatasetTags(
  primary?: JojoDatasetTags,
  fallback?: JojoDatasetTags,
): JojoDatasetTags | undefined {
  if (!primary && !fallback) return undefined;
  const types = primary?.types !== undefined ? primary.types : fallback?.types;
  const themes = primary?.themes !== undefined ? primary.themes : fallback?.themes;
  const labels = primary?.labels !== undefined ? primary.labels : fallback?.labels;
  return {
    ...(types?.length ? { types } : {}),
    ...(themes?.length ? { themes } : {}),
    ...(labels?.length ? { labels } : {}),
  };
}

export function applyStarterDatasetCuration<
  T extends Partial<Pick<JojoCatalogEntry, "datasetId" | "type" | "tags" | "yearsLabel" | "yearRange" | "description" | "sortWeight" | "capabilities">>,
>(entry: T): T & StarterDatasetCuration {
  const starter = getStarterDatasetCuration(entry.datasetId);
  if (!starter) return entry;
  const tags = mergeDatasetTags(entry.tags, starter.tags);
  const yearsLabel = entry.yearsLabel ?? starter.yearsLabel;
  const yearRange = entry.yearRange ?? starter.yearRange;
  const description = entry.description ?? starter.description;
  const sortWeight = entry.sortWeight ?? starter.sortWeight;
  const capabilities = entry.capabilities ?? starter.capabilities;
  return {
    ...entry,
    ...(tags ? { tags } : {}),
    ...(yearsLabel !== undefined ? { yearsLabel } : {}),
    ...(yearRange !== undefined ? { yearRange } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(sortWeight !== undefined ? { sortWeight } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
  };
}

export function resolveCuratedDatasetTags(
  dataset: Pick<JojoCatalogEntry, "type" | "tags"> & { datasetId?: string },
): NormalizedDatasetTags {
  const curated = applyStarterDatasetCuration(dataset);
  return resolveDatasetTags(curated);
}
