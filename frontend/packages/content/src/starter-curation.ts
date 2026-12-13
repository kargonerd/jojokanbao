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

const INTERNATIONAL_NEWS_FEED_IDS = new Set([
  "news-ap",
  "news-guardian",
  "news-bloomberg",
  "news-nyt",
  "news-reuters",
  "news-ft",
  "news-axios",
  "news-npr",
  "news-nikkei",
  "news-zaobao",
  "news-aljazeera",
  "news-scmp",
  "news-cna",
  "news-dw",
  "news-focus-taiwan",
  "news-africanews",
  "news-agencia-brasil",
]);

function bookCuration(
  themes: JojoThemeTag[],
  extra: Omit<StarterDatasetCuration, "tags"> & {
    types?: JojoDatasetTags["types"];
    periods?: JojoDatasetTags["periods"];
  } = {},
): StarterDatasetCuration {
  const { types, periods, ...rest } = extra;
  return {
    ...rest,
    tags: {
      ...(types?.length ? { types } : {}),
      themes,
      ...(periods?.length ? { periods } : {}),
    },
  };
}

/**
 * Fallback starter metadata used until `catalog.jox` carries curated tags/descriptions
 * from `tools/catalog-curation.json`. Explicit non-empty fields on a catalog entry always win.
 */
export const STARTER_DATASET_CURATION: Readonly<Record<string, StarterDatasetCuration>> = {
  rmrb: {
    description: "中国共产党中央委员会机关报，创刊于1948年6月15日（前身为晋察冀日报与晋冀鲁豫人民日报），完整记录新中国成立以来党史、时政方针、社论评论与社会变迁。",
    yearsLabel: "1946–2026",
    yearRange: [1946, 2026],
    sortWeight: 100,
    tags: { types: ["报纸"], themes: ["时政新闻"] },
    capabilities: { pdf: true, text: true, search: true, ai: true },
  },
  ckxx: {
    description: "新华社主办的国际时事参考报刊，选译各国通讯社与报刊报道，系统呈现冷战格局、亚非拉民族解放运动与全球政治经济动态。",
    yearsLabel: "1957–2000",
    yearRange: [1957, 2000],
    sortWeight: 95,
    tags: { types: ["报纸"], themes: ["国际外事"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  whb: {
    description: "创刊于1938年的综合性大型日报，历经抗战、解放战争与新中国成立后文化知识界与社会变迁，兼具历史厚度与报业文献价值。",
    yearsLabel: "1938–1999",
    yearRange: [1938, 1999],
    sortWeight: 92,
    tags: { types: ["报纸"], themes: ["时政新闻"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  hq: {
    description: "中国共产党中央委员会主办的政治理论半月刊与月刊（1958–1988），集中刊载重大理论文章、社论、经济建设政策研究与历史文献。",
    yearsLabel: "1958–1988",
    yearRange: [1958, 1988],
    sortWeight: 90,
    tags: { types: ["期刊"], themes: ["时政新闻"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  rmhb: {
    description: "新中国成立后创办的国家级大型摄影画报，以丰富纪实影像直观记录工业化建设、土地改革、文化体育与百姓生活风貌。",
    yearsLabel: "1950–2000",
    yearRange: [1950, 2000],
    sortWeight: 85,
    tags: { types: ["期刊"], themes: ["文学艺术"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },
  sjzs: {
    description: "1934年创刊的综合性国际问题半月刊，聚焦国际政治风云、外交政策评论、外国社会观察与现代史专题资料。",
    yearsLabel: "1934–1999",
    yearRange: [1934, 1999],
    sortWeight: 80,
    tags: { types: ["期刊"], themes: ["国际外事"] },
    capabilities: { pdf: true, text: false, search: false, ai: false },
  },

  "1844-nian-jing-ji-xue-zhe-xue-shou-gao": bookCuration(["哲学思想", "政治经济学", "马列经典"]),
  "1848-nian-zhi-1850-nian-de-fa-lan-xi-jie-ji-dou-zheng": bookCuration(["马列经典"]),
  "bian-zheng-wei-wu-zhu-yi-li-shi-wei-wu-zhu-yi": bookCuration(["哲学思想"]),
  "chen-yong-gui-chuan": bookCuration(["党史与文献"], { periods: ["建国初期", "文革十年"] }),
  "da-zhong-zhe-xue": bookCuration(["哲学思想"], { periods: ["土地革命与抗战"] }),
  "de-yi-zhi-yi-shi-xing-tai-jie-xuan-ben": bookCuration(["哲学思想", "马列经典"]),
  "di-qiu-de-hong-piao-dai": bookCuration(["文学艺术", "党史与文献"], { periods: ["土地革命与抗战"] }),
  "di-guo-zhu-yi-shi-zi-ben-zhu-yi-de-zui-gao-jie-duan": bookCuration(["政治经济学", "马列经典"]),
  "fa-lan-xi-nei-zhan": bookCuration(["马列经典"]),
  "fan-du-lin-lun": bookCuration(["哲学思想", "马列经典"]),
  "ge-da-gang-ling-pi-pan": bookCuration(["政治经济学", "马列经典"]),
  "ge-ming-zao-fan-nian-dai-shang-hai-wen-ge-yun-dong-shi-gao": bookCuration(["党史与文献"], { periods: ["文革十年"] }),
  "gong-zi-jia-ge-he-li-run": bookCuration(["政治经济学", "马列经典"]),
  "gong-chan-dang-xuan-yan-ji-nian-ban": bookCuration(["马列经典"]),
  "gong-chan-zhu-yi-yun-dong-zhong-de-zuo-pai-you-zhi-bing": bookCuration(["马列经典"]),
  "gong-he-guo-de-li-cheng": bookCuration(["党史与文献"], { periods: ["建国初期", "文革十年", "改革开放后"] }),
  "gu-yong-lao-dong-yu-zi-ben": bookCuration(["政治经济学", "马列经典"]),
  "guan-yu-guo-ji-gong-chan-zhu-yi-yun-dong-zong-lu-xian-de-lun-zhan": bookCuration(["国际外事", "党史与文献", "时政新闻"], { periods: ["建国初期"] }),
  "guo-jia-yu-ge-ming": bookCuration(["马列经典"]),
  "hong-xing-zhao-yao-zhong-guo": bookCuration(["国际外事", "党史与文献", "文学艺术"], { periods: ["土地革命与抗战"] }),
  "jia-ting-si-you-zhi-he-guo-jia-de-qi-yuan": bookCuration(["马列经典"]),
  "ju-ren-de-bei-ying": bookCuration(["党史与文献"], { periods: ["建国初期", "文革十年"] }),
  "lan-tai-gao-cun": bookCuration(["党史与文献"], { periods: ["土地革命与抗战", "解放战争"] }),
  "lian-gong-bu-dang-shi-jian-ming-jiao-cheng": bookCuration(["党史与文献", "马列经典"]),
  "lie-ning-lun-xin-jing-ji-zheng-ce": bookCuration(["政治经济学", "马列经典"]),
  "lie-ning-xuan-ji": bookCuration(["马列经典"]),
  "lu-xun-quan-ji": bookCuration(["文学艺术"], { periods: ["建党与早期", "土地革命与抗战"] }),
  "lu-de-wei-xi-fei-er-ba-ha-he-de-guo-gu-dian-zhe-xue-de-zhong-jie": bookCuration(["哲学思想", "马列经典"]),
  "lu-yi-bo-na-ba-de-wu-yue-shi-ba-ri": bookCuration(["马列经典"]),
  "lun-ge-ren-zai-li-shi-shang-de-zuo-yong-wen-ti": bookCuration(["哲学思想"]),
  "lun-guo-jia": bookCuration(["马列经典"]),
  "lun-ma-ke-si-en-ge-si-ji-ma-ke-si-zhu-yi": bookCuration(["马列经典"]),
  "ma-ke-si-en-ge-si-quan-ji": bookCuration(["马列经典"]),
  "ma-ke-si-en-ge-si-wen-ji": bookCuration(["马列经典"]),
  "ma-ke-si-en-ge-si-xuan-ji": bookCuration(["马列经典"]),
  "ma-ke-si-zhu-yi-de-san-ge-lai-yuan-he-san-ge-zu-cheng-bu-fen": bookCuration(["马列经典"]),
  "man-chang-de-ge-ming": bookCuration(["国际外事", "党史与文献"], { periods: ["文革十年"] }),
  "mao-ze-dong-chuan": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-nian-pu": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-shi-ci-quan-bian-jian-shang": bookCuration(["文学艺术", "党史与文献"], {
    periods: ["土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-shi-ci-xin-shang-da-zi-ben": bookCuration(["文学艺术", "党史与文献"], {
    periods: ["土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-si-xiang-wan-sui-1-1913-1943-xuan-ji-1-5-he-bing-ban": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-wen-ji": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "mao-ze-dong-xuan-ji": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期"],
  }),
  "mao-ze-dong-zi-zhuan-dian-cang-ban": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战"],
  }),
  "mao-ze-dong-zi-shu": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期"],
  }),
  "mao-zhu-xi-dui-ma-ke-si-zhu-yi-zhe-xue-de-zhu-yao-gong-xian": bookCuration(["哲学思想", "党史与文献"], {
    periods: ["建国初期", "文革十年"],
  }),
  "qi-ben-yu-hui-yi-lu": bookCuration(["党史与文献"], { periods: ["文革十年"] }),
  "qing-hua-kuai-da-fu": bookCuration(["党史与文献"], { periods: ["文革十年"] }),
  "she-hui-min-zhu-dang-zai-min-zhu-ge-ming-zhong-de-liang-zhong-ce-l-e": bookCuration(["马列经典"]),
  "she-hui-zhu-yi-cong-kong-xiang-dao-ke-xue-de-fa-zhan": bookCuration(["马列经典"]),
  "she-hui-zhu-yi-zheng-zhi-jing-ji-xue-1976-wei-ding-gao-di-er-ban": bookCuration(["政治经济学", "党史与文献"], {
    periods: ["文革十年"],
  }),
  "shui-shi-zui-ke-ai-de-ren": bookCuration(["文学艺术"], { periods: ["建国初期"] }),
  "shen-me-shi-wei-wu-lun-shen-me-shi-wei-xin-lun": bookCuration(["哲学思想"]),
  "shen-sheng-jia-zu": bookCuration(["哲学思想", "马列经典"]),
  "sheng-yu-jia-zhi-li-lun-zi-ben-lun-di-si-juan": bookCuration(["政治经济学", "马列经典"]),
  "shi-nian-fei-meng-huang-jin-hai-hui-yi-lu-xiu-ding-ban": bookCuration(["党史与文献"], { periods: ["文革十年"] }),
  "shi-nian-lun-zhan": bookCuration(["国际外事", "党史与文献", "时政新闻"], { periods: ["建国初期"] }),
  "shi-jian-lun": bookCuration(["哲学思想", "党史与文献"], { periods: ["土地革命与抗战"] }),
  "su-lian-she-hui-zhu-yi-jing-ji-wen-ti": bookCuration(["政治经济学", "马列经典"]),
  "wei-wu-zhu-yi-he-jing-yan-pi-pan-zhu-yi": bookCuration(["哲学思想", "马列经典"]),
  "xi-fang-zhe-xue-jian-shi": bookCuration(["哲学思想"]),
  "xin-qing-nian-yuan-ban": bookCuration(["文学艺术", "时政新闻", "党史与文献"], {
    types: ["期刊", "图书文献"],
    yearsLabel: "1915 — 1926",
    yearRange: [1915, 1926],
  }),
  "ying-guo-gong-ren-jie-ji-zhuang-kuang": bookCuration(["政治经济学", "马列经典"]),
  "zen-me-ban": bookCuration(["马列经典"]),
  "zhang-chun-qiao-yu-zhong-jia-shu": bookCuration(["党史与文献"], { periods: ["文革十年", "改革开放后"] }),
  "zhe-xue-de-pin-kun": bookCuration(["哲学思想", "政治经济学", "马列经典"]),
  "zhe-xue-yu-sheng-huo": bookCuration(["哲学思想"], { periods: ["土地革命与抗战"] }),
  "zheng-zhi-jing-ji-xue-gai-lun": bookCuration(["政治经济学"]),
  "zheng-zhi-jing-ji-xue-pi-pan": bookCuration(["政治经济学", "马列经典"]),
  "zhou-en-lai-xuan-ji-shang-xia-juan": bookCuration(["党史与文献"], {
    periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期", "文革十年"],
  }),
  "zi-ben-lun-ji-nian-ban": bookCuration(["政治经济学", "马列经典"]),
  "zi-ran-bian-zheng-fa": bookCuration(["哲学思想", "马列经典"]),
};

export function getStarterDatasetCuration(datasetId?: string): StarterDatasetCuration | undefined {
  if (!datasetId) return undefined;
  const direct = STARTER_DATASET_CURATION[datasetId];
  if (direct) return direct;
  if (datasetId.startsWith("news-")) {
    return {
      tags: {
        types: ["报纸"],
        themes: INTERNATIONAL_NEWS_FEED_IDS.has(datasetId) ? ["时政新闻", "国际外事"] : ["时政新闻"],
        periods: ["改革开放后"],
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
  const types = primary?.types?.length ? primary.types : fallback?.types;
  const themes = primary?.themes?.length ? primary.themes : fallback?.themes;
  const periods = primary?.periods?.length ? primary.periods : fallback?.periods;
  return {
    ...(types?.length ? { types } : {}),
    ...(themes?.length ? { themes } : {}),
    ...(periods?.length ? { periods } : {}),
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
  dataset: Pick<JojoCatalogEntry, "type" | "tags" | "yearRange" | "yearsLabel"> & { datasetId?: string },
): NormalizedDatasetTags {
  const curated = applyStarterDatasetCuration(dataset);
  return resolveDatasetTags(curated);
}
