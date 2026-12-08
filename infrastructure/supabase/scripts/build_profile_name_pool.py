"""Build the curated 2-3 character reader-code name pool."""

from __future__ import annotations

import argparse
import hashlib
import random
import re
from dataclasses import dataclass
from pathlib import Path


CJK_2_TO_3 = re.compile(r"^[\u3400-\u9fff]{2,3}$")
SHUFFLE_SEED = 20261205


@dataclass(frozen=True)
class BaseWord:
    text: str
    kind: str  # "animal" | "plant" | "scenery" | "artifact"
    has_color: bool = False
    has_season: bool = False
    has_geo: bool = False


COLOR_CHARS = set("青白黑红黄蓝绿紫灰银金朱翠墨素苍玄黛赤碧绯绛缃褐彩")
SEASON_WEATHER_CHARS = set("春夏秋冬晨夜暮晓晴雨风霜雪露雾云星月寒暑暖凉冰雷电霞虹阴")
GEO_DIR_CHARS = set("山海林松竹溪江河湖泉谷岛洲川原野南北东西远近高深")


def make_base(text: str, kind: str) -> BaseWord:
    if len(text) != 2:
        raise ValueError(f"base noun must be 2 chars, got {text!r}")
    chars = set(text)
    return BaseWord(
        text=text,
        kind=kind,
        has_color=bool(chars & COLOR_CHARS),
        has_season=bool(chars & SEASON_WEATHER_CHARS),
        has_geo=bool(chars & GEO_DIR_CHARS),
    )


# Curated 2-char nouns eligible for clean prefix/suffix composition.
BASE_WORD_SPECS: dict[str, tuple[str, ...]] = {
    "animal": (
        "雪豹", "云豹", "猎豹", "棕熊", "黑熊", "灰狼", "狐狸", "浣熊",
        "水獭", "河狸", "兔狲", "猞猁", "赤狐", "银狐", "雪狐", "白狐",
        "麋鹿", "马鹿", "驼鹿", "驯鹿", "熊猫", "松鼠", "刺猬", "袋鼠",
        "水豚", "斑马", "羊驼", "海狮", "海豚", "白鲸", "蓝鲸", "虎鲸",
        "灰鲸", "角鲸", "江豚", "海豹", "海龟", "海马", "海星", "海鸥",
        "海燕", "海雀", "海鹦", "海螺", "苍鹰", "翠鸟", "渡鸦", "企鹅",
        "孔雀", "天鹅", "鸳鸯", "雨燕", "白鹭", "苍鹭", "夜鹭", "池鹭",
        "夜莺", "云雀", "画眉", "百灵", "喜鹊", "山雀", "杜鹃", "鹌鹑",
        "朱鹮", "白鹤", "灰雁", "鸿雁", "大雁", "雪鸮", "红隼", "游隼",
        "鱼鹰", "猎鹰", "山鹰", "白鸽", "信鸽", "斑鸠", "松鸦", "寒鸦",
        "蓝鹊", "锦鸡", "白鹇", "雷鸟", "彩鹬", "田鹬", "文鸟", "黄鹂",
        "翠雀", "雪雀", "麻雀", "家燕", "沙燕", "岩燕", "水雉", "水母",
        "珊瑚", "贝壳", "锦鲤", "金鱼", "飞鱼", "银鱼", "蝴蝶", "蜻蜓",
        "螳螂", "蜜蜂", "蟋蟀", "树懒", "考拉", "灵猫", "狸猫", "山猫",
        "豹猫", "野马", "绿鹭", "燕鸥", "沙鸥", "白鲨", "蓝鲨", "鲸鲨",
        "羚羊", "岩羊", "盘羊", "雪兔", "灰兔", "山兔", "野兔", "白兔",
        "白鹳", "黑鹳", "鸬鹚", "白燕", "金燕", "金蝉", "雪蟹", "凤蝶",
        "蓝蝶", "灰蝶", "白鹿", "青鹿", "花鹿", "灵鹿", "寒蝉", "秋蝉",
        "春燕", "紫燕", "金雕", "白雕", "海雕", "苍隼", "雪雁", "孤雁",
        "林鸮", "青鸟", "青鸾",
    ),
    "plant": (
        "牡丹", "芍药", "梅花", "兰花", "菊花", "荷花", "莲花", "桃花",
        "杏花", "梨花", "桂花", "茉莉", "海棠", "山茶", "杜鹃", "紫薇",
        "木棉", "樱花", "腊梅", "月季", "玫瑰", "百合", "水仙", "丁香",
        "芙蓉", "木兰", "玉兰", "栀子", "合欢", "紫藤", "凌霄", "蔷薇",
        "木槿", "迎春", "连翘", "报春", "瑞香", "含笑", "睡莲", "碗莲",
        "菱角", "菖蒲", "芦苇", "芒草", "紫苏", "薄荷", "艾草", "罗勒",
        "肉桂", "白芷", "当归", "半夏", "忍冬", "辛夷", "苏木", "沉香",
        "檀香", "青蒿", "黄精", "茯苓", "灵芝", "人参", "甘草", "枸杞",
        "山楂", "银杏", "梧桐", "枫树", "柳树", "杨树", "松树", "柏树",
        "榕树", "槐树", "桦树", "椰树", "樟树", "榆树", "桃树", "橘树",
        "冷杉", "云杉", "水杉", "红杉", "雪松", "白桦", "红枫", "青枫",
        "乌桕", "紫荆", "刺桐", "泡桐", "栾树", "香樟", "女贞", "冬青",
        "朴树", "榉树", "栎树", "栗树", "樱桃", "杨梅", "枇杷", "青梅",
        "乌梅", "石榴", "葡萄", "草莓", "蓝莓", "桑葚", "荔枝", "龙眼",
        "柠檬", "金橘", "佛手", "芭蕉", "椰子", "橄榄", "茶树", "龙井",
        "毛峰", "普洱", "乌龙", "白茶", "青茶", "红茶", "绿茶", "银针",
        "寿眉", "单丛", "翠竹", "毛竹", "紫竹", "斑竹", "箭竹", "青苔",
        "卷柏", "石韦", "浮萍", "香蒲", "麦冬", "鸢尾", "文竹", "吊兰",
        "芦荟", "绿萝", "苏铁", "银桦", "香椿", "木香", "络石", "石蒜",
        "雏菊", "野菊", "墨菊", "翠菊", "桂竹", "铃兰", "昙花", "苜蓿",
        "松果", "松针", "松脂", "橡子", "榛子", "栗子", "松子", "银柳",
        "垂柳", "青柳", "金柳", "春兰", "墨兰", "建兰", "蕙兰", "寒兰",
        "石斛", "春菊", "秋菊", "寒菊", "夏荷", "秋荷", "白莲", "青莲",
        "红莲", "金莲", "雪莲", "玉莲", "春梅", "红梅", "白梅", "绿梅",
        "寒梅", "冬梅", "春桃", "碧桃", "山桃", "白桃", "金桂", "银桂",
        "丹桂", "月桂", "青竹", "苦竹", "湘竹", "枫叶", "竹叶", "荷叶",
        "松叶", "柏叶", "柳叶", "桑叶", "茶芽", "新芽", "红豆", "相思",
        "松茸", "竹荪", "雪梨", "青杏", "红柿", "山核", "香榧",
    ),
    # Static outdoor landscapes & poetic phenomena (safe with weather/time/place affixes)
    "scenery": (
        "星河", "银河", "星海", "星云", "星辰", "弦月", "新月", "满月",
        "残月", "弯月", "月影", "月晕", "浪花", "涟漪", "波纹", "烟波",
        "碧波", "清波", "秋水", "春水", "寒潭", "深潭", "清泉", "温泉",
        "飞瀑", "溪流", "山涧", "幽谷", "峡谷", "深谷", "空谷", "草原",
        "高原", "平川", "旷野", "原野", "绿洲", "沙洲", "沙丘", "孤岛",
        "群岛", "海湾", "港湾", "海岸", "礁石", "悬崖", "峭壁", "山峰",
        "雪峰", "险峰", "云海", "雾凇", "冰川", "雪原", "冰原", "苔原",
        "林海", "松涛", "竹海", "花海", "草甸", "苇荡", "水乡", "江南",
        "塞北", "关山", "沧海", "昆仑", "苍梧", "蓬莱", "瀛洲", "云梦",
        "潇湘", "秦岭", "天山", "长白", "太行", "五岳", "终南", "天台",
        "雁荡", "武夷", "黄山", "庐山", "峨眉", "青城", "罗浮", "莫干",
        "衡山", "华山", "泰山", "嵩山", "恒山", "微风", "清风", "和风",
        "朔风", "长风", "松风", "山风", "海风", "秋风", "春风", "细雨",
        "微雨", "春雨", "秋雨", "夜雨", "烟雨", "梅雨", "初雪", "瑞雪",
        "飞雪", "残雪", "晴岚", "山岚", "薄雾", "轻雾", "晨雾", "暮霭",
        "彩云", "流云", "浮云", "行云", "晴云", "孤云", "春潮", "秋潮",
        "晚潮", "夜潮", "山月", "江月", "海月", "松月", "竹月", "秋月",
        "春月", "冬月", "霜月", "雪月", "山影", "林影", "云影", "水影",
        "花影", "竹影", "松影", "树影", "石影", "帆影", "鸥影", "鹤影",
        "青山", "远山", "空山", "寒山", "孤山", "春山", "秋山", "雪山",
        "云山", "长河", "清河", "冰河", "山溪", "清溪", "竹溪", "松溪",
        "花溪", "梅溪", "桃溪", "柳溪", "碧海", "苍海", "云津", "津渡",
    ),
    # Aesthetic artifacts, instruments, books, boats, tea wares
    "artifact": (
        "青瓷", "白瓷", "黑瓷", "彩瓷", "汝窑", "钧窑", "哥窑", "官窑",
        "定窑", "龙泉", "紫砂", "陶笛", "玉璧", "玉佩", "玉镯", "玉簪",
        "翡翠", "琥珀", "玛瑙", "琉璃", "水晶", "珍珠", "碧玺", "松石",
        "青金", "端砚", "歙砚", "洮砚", "澄泥", "徽墨", "松烟", "宣纸",
        "湖笔", "狼毫", "羊毫", "兼毫", "紫毫", "印章", "竹简", "木牍",
        "帛书", "碑帖", "拓片", "活字", "铅字", "信笺", "花笺", "诗笺",
        "书签", "书案", "书灯", "烛台", "香炉", "铜炉", "熏香", "线香",
        "折扇", "团扇", "羽扇", "纸伞", "斗笠", "蓑衣", "灯笼", "宫灯",
        "风铃", "铜铃", "沙漏", "日晷", "怀表", "罗盘", "司南", "星盘",
        "火漆", "图章", "风筝", "纸鸢", "古琴", "古筝", "琵琶", "二胡",
        "月琴", "阮咸", "柳琴", "扬琴", "三弦", "竹笛", "长笛", "洞箫",
        "排箫", "芦笙", "笙箫", "编钟", "云锦", "蜀锦", "宋锦", "壮锦",
        "苏绣", "湘绣", "蜀绣", "素锦", "轻纱", "青衫", "白衣", "灯塔",
        "钟楼", "鼓楼", "凉亭", "水榭", "长廊", "回廊", "石桥", "木桥",
        "拱桥", "古道", "青石", "石阶", "石碑", "渡口", "码头", "栈道",
        "木舟", "扁舟", "画舫", "帆船", "渔舟", "孤舟", "茶壶", "紫壶",
        "茶盏", "盖碗", "酒盏", "玉爵", "青铜", "铜镜", "银镜", "屏风",
        "飞檐", "玉箫", "铜壶", "风车", "水车", "船桨", "风帆", "白帆",
        "归帆", "孤帆", "渔火", "灯火", "烛火", "画卷", "书卷", "长卷",
        "手卷", "诗集", "文集", "画册", "札记", "手札", "尺素", "锦书",
        "竹书", "丹青", "水墨", "白描", "篆刻", "雕版", "墨盒", "砚台",
        "笔洗", "笔筒", "镇纸", "瓷瓶", "梅瓶", "玉瓶", "胆瓶", "锦囊",
        "香囊", "玉笛", "青灯", "银灯",
    ),
}

# Pure 3-char words.
PURE_3CHAR_WORDS: tuple[str, ...] = (
    # Animals
    "东北虎", "华南虎", "非洲狮", "金钱豹", "北极熊", "藏羚羊", "野牦牛",
    "大熊猫", "小熊猫", "金丝猴", "长臂猿", "黑猩猩", "大猩猩", "花栗鼠",
    "树袋熊", "鸭嘴兽", "食蚁兽", "长颈鹿", "非洲象", "亚洲象", "野骆驼",
    "穿山甲", "座头鲸", "抹香鲸", "火烈鸟", "丹顶鹤", "猫头鹰", "啄木鸟",
    "帝企鹅", "扬子鳄", "眼镜蛇", "变色龙", "小丑鱼", "寄居蟹", "独角仙",
    "萤火虫", "海东青", "信天翁", "知更鸟", "绿头鸭", "相思鸟", "太平鸟",
    "绣眼鸟", "织布鸟", "白头翁", "太阳鸟", "蓝孔雀", "黑天鹅", "白天鹅",
    "大海雀", "北极狐", "耳廓狐", "果子狸", "小灵猫", "斑海豹", "象海豹",
    "比目鱼", "秋刀鱼", "金枪鱼", "蝴蝶鱼", "神仙鱼", "灯笼鱼", "鹦鹉螺",
    "中华鲟", "胭脂鱼", "大黄鱼", "小黄鱼", "蓝鲸鱼", "纺织娘", "凤尾蝶",
    "枯叶蝶", "蓝闪蝶", "银喉雀", "白鹡鸰", "灰鹡鸰", "戴胜鸟", "伯劳鸟",
    # Plants
    "向日葵", "蒲公英", "三色堇", "风信子", "勿忘我", "满天星", "康乃馨",
    "牵牛花", "虞美人", "金银花", "紫罗兰", "薰衣草", "紫云英", "迷迭香",
    "百里香", "柠檬草", "马鞭草", "车前草", "含羞草", "三叶草", "狗尾草",
    "灯芯草", "夏枯草", "益母草", "鼠尾草", "风铃草", "勿忘草", "天竺葵",
    "大丽花", "格桑花", "彼岸花", "金盏花", "鸡蛋花", "栀子花", "桂花树",
    "樱花树", "海棠花", "合欢花", "木棉花", "石榴花", "芙蓉花", "凌霄花",
    "茶花树", "紫荆花", "迎春花", "报春花", "长寿花", "凤凰花", "君子兰",
    "蝴蝶兰", "蟹爪兰", "吊兰花", "马蹄莲", "鹤望兰", "香雪兰", "晚香玉",
    "夜来香", "小苍兰", "矢车菊", "波斯菊", "万寿菊", "松果菊", "郁金香",
    "藏红花", "番红花", "仙人掌", "仙人球", "龟背竹", "南天竹", "凤尾竹",
    "罗汉松", "迎客松", "落叶松", "马尾松", "红豆杉", "银杏树", "梧桐树",
    "枫叶树", "白杨树", "垂柳树", "白桦树", "柠檬树", "无花果", "猕猴桃",
    "百香果", "火龙果", "牛油果", "碧螺春", "铁观音", "大红袍", "白牡丹",
    # Nature / Geography / Colors
    "天水碧", "暮山紫", "远山黛", "晴山蓝", "月光白", "松花绿", "秋波蓝",
    "天青色", "胭脂红", "琥珀黄", "朱砂红", "青花蓝", "竹叶青", "苍山雪",
    "洱海月", "西湖柳", "南山竹", "东篱菊", "北冥鱼", "扶摇风", "逍遥游",
    "寒山寺", "烟雨楼", "岳阳楼", "黄鹤楼", "滕王阁", "蓬莱岛", "桃花源",
    "杏花村", "断桥雪", "平湖月", "玉龙雪", "梅里雪", "九寨沟", "张家界",
    "武陵源", "雁荡山", "武夷山", "井冈山", "三清山", "龙虎山", "神农架",
    "太白山", "贺兰山", "六盘山", "祁连山", "昆仑山", "天目山", "莫干山",
    "天平山", "栖霞山", "紫金山", "玄武湖", "莫愁湖", "太湖水", "阳澄湖",
    "千岛湖", "西子湖", "东钱湖", "瘦西湖", "大明湖", "趵突泉", "虎跑泉",
    "惠山泉", "珍珠泉", "蝴蝶泉", "月牙泉", "鸣沙山", "嘉峪关", "山海关",
    "居庸关", "玉门关", "阳关道", "剑门关", "函谷关", "风陵渡", "赤壁矶",
    "采石矶", "燕子矶", "金山寺", "北固亭", "白帝城", "瞿塘峡", "巫山云",
    "西陵峡", "虎跳峡", "澜沧江", "松花江", "鸭绿江", "图们江", "牡丹江",
    "漓江水", "湘江水", "钱塘潮", "富春江", "新安江", "楠溪江", "都江堰",
    "秦淮河", "白河水", "灞桥柳", "渭城雨", "阳关雪", "长安城", "洛阳城",
    "姑苏城", "金陵城", "临安城", "扬州城", "泉州港", "麦积山",
    # Culture / Artifacts / Literary
    "青花瓷", "粉彩瓷", "珐琅彩", "白玉兰", "青金石", "月光石", "孔雀石",
    "黑曜石", "绿松石", "猫眼石", "虎眼石", "太阳石", "雨花石", "太湖石",
    "灵璧石", "寿山石", "鸡血石", "田黄石", "青田石", "昌化石", "巴林石",
    "端溪砚", "澄泥砚", "松花砚", "红丝砚", "洮河砚", "线装书", "活字印",
    "木活字", "雕版印", "明信片", "藏书票", "走马灯", "孔明灯", "河灯影",
    "油纸伞", "羽毛扇", "折纸鹤", "千纸鹤", "竹蜻蜓", "七巧板", "华容道",
    "九连环", "鲁班锁", "万花筒", "望远镜", "八音盒", "留声机", "唱片机",
    "胶片机", "打字机", "马头琴", "葫芦丝", "手风琴", "小提琴", "大提琴",
    "钢琴曲", "口琴声", "木吉他", "萨克斯", "单簧管", "三角铁", "香云纱",
    "广绣扇", "苏绣帕", "扎染布", "蜡染布", "夏布衫", "青布衫", "旧书摊",
    "旧书店", "阅览室", "图书馆", "藏书阁", "文渊阁", "天一阁", "白鹿洞",
    "观象台", "浑天仪", "地动仪", "指南车", "司南盘", "罗盘针", "日晷仪",
    "铜壶漏", "更漏声", "晨钟声", "暮鼓声", "广陵散", "高山水", "流水曲",
    "春江月", "汉宫月", "阳春雪", "白雪曲", "幽兰操", "秋风辞", "归去来",
    "桃花扇", "长生殿", "牡丹亭", "西厢记", "浮生记", "茶经卷", "竹谱卷",
    "兰谱卷", "梅谱卷", "菊谱卷", "十竹斋", "荣宝斋", "朵云轩", "涵芬楼",
    "看报人", "读书人", "剪报集", "旧报纸", "油墨香",
)

# 2-char pure words (including solar terms, times, atmospheric phenomena, and everyday items
# that are great on their own but shouldn't be prefixed/suffixed randomly).
EXTRA_PURE_2CHAR: tuple[str, ...] = (
    # Solar terms & times
    "立春", "雨水", "惊蛰", "春分", "清明", "谷雨", "立夏", "小满",
    "芒种", "夏至", "小暑", "大暑", "立秋", "处暑", "白露", "秋分",
    "寒露", "霜降", "立冬", "小雪", "大雪", "冬至", "小寒", "大寒",
    "晨曦", "朝露", "晚霞", "余晖", "暮色", "曙光", "晨光", "星光",
    "月光", "微光", "极光", "流萤", "北斗", "南斗", "启明", "长庚",
    "彩虹", "霓虹", "流星", "彗星", "潮汐", "海潮", "骤雨", "阵雨",
    "苍穹", "天际", "黎明", "拂晓", "黄昏", "薄暮", "深夜", "午夜",
    "子夜", "初晴", "新晴", "久晴", "清昼", "清夜", "良夜", "月夜",
    "雪夜", "雨夜", "风夜", "霜夜", "星夜", "晴空", "碧空", "长空",
    "夜空", "星空",
    # Literary & traditional imagery
    "扶摇", "听风", "观海", "知秋", "问雪", "寻梅", "煮茶", "栖梧",
    "望月", "泊舟", "归帆", "松韵", "竹韵", "梅韵", "兰心", "清欢",
    "素履", "浮生", "闲情", "微澜", "澄怀", "观止", "致远", "明德",
    "修竹", "嘉木", "芳菲", "葳蕤", "灼华", "桃夭", "蒹葭", "采薇",
    "鹿鸣", "鹤唳", "凤栖", "鸿渐", "鱼跃", "鸢飞", "沧浪", "桑榆",
    "槐序", "兰秋", "梅月", "桂月", "菊月", "霜月", "杏月", "桃月",
    "荷月", "葭月", "腊月", "元夜", "上巳", "花朝", "重阳", "七夕",
    "中秋", "端午", "除夕", "白泽", "麒麟", "玄武", "朱雀", "白虎",
    "青龙", "鲲鹏", "灵犀", "锦瑟", "瑶琴", "素琴", "寒玉", "琼枝",
    "玉树", "瑶草", "琪花", "忘忧", "长乐", "永安", "泰宁", "清平",
    "和光", "同尘", "知白", "守黑", "虚室", "生白", "止水", "明镜",
    "冰心", "玉壶", "竹露", "梅雪", "兰风", "荷风", "杏雨", "梨云",
    "柳烟", "枫霜", "芦雪", "荻花", "苇风", "麦浪", "稻香", "茶烟",
    "书香", "墨香", "砚田", "笔耕", "芸窗", "雪窗", "萤窗", "蕉窗",
    "竹窗", "松窗", "梅窗", "山房", "草堂", "精舍", "别业", "幽居",
    "闲居", "静居", "雅集", "清谈", "雅言", "微言", "直笔", "春秋",
    "冬夏", "朝夕", "晨昏", "岁时", "风物", "物候", "草木", "虫鱼",
    "鸟兽", "山川", "日月", "星汉", "云汉", "天河", "银汉", "清晖",
    "晴光", "韶光", "春光", "秋光", "月色", "山色", "水色", "天色",
    "云色", "霜色", "雪色", "烟色", "竹色", "松色", "柳色", "草色",
    "花色", "秋声", "风声", "雨声", "雪声", "水声", "泉声", "涛声",
    "松声", "竹声", "钟声", "磬声", "琴声", "笛声", "箫声", "书声",
    "鹤声", "雁声", "蝉声", "鸟啼", "猿啼", "鹤舞", "蝶舞",
    # Everyday artifacts/food/creatures kept purely as standalone names
    "犀牛", "河马", "野猪", "黑豹", "花豹", "灰熊", "白熊", "瓜片",
    "猴魁", "土豆", "红薯", "山药", "芋头", "莲藕", "荸荠", "萝卜",
    "竹笋", "春笋", "冬笋", "蘑菇", "香菇", "木耳", "银耳", "豌豆",
    "蚕豆", "花生", "芝麻", "亚麻", "棉花", "小麦", "大麦", "燕麦",
    "荞麦", "水稻", "高粱", "玉米", "青蛙", "壁虎", "蜗牛", "田螺",
    "鲍鱼", "青蟹", "花蟹", "龙虾", "对虾", "扇贝", "章鱼", "乌贼",
    "鱿鱼", "陶罐", "油墨", "钢笔", "墨水", "台灯", "算盘", "木匣",
    "漆盒", "锦盒", "藤椅", "窗棂", "瓦当", "青砖", "灰瓦", "黛瓦",
    "铁壶", "木轮", "围棋", "象棋", "棋盘", "棋子", "铜锁", "木梳",
    "镜台", "书箱", "竹席", "蒲团", "葫芦", "印泥", "棱镜", "剪纸",
    "皮影", "陀螺", "炉火", "柴扉", "竹扉", "花窗", "麻布", "粗布",
)


@dataclass(frozen=True)
class Affix:
    char: str
    category: str
    allowed_kinds: tuple[str, ...]


PREFIXES: tuple[Affix, ...] = (
    # Restraint/elegant colors suitable for animals too (e.g. 玄豹, 银狐, 墨鸦)
    *(Affix(c, "color", ("animal", "plant", "scenery", "artifact")) for c in (
        "青", "白", "墨", "素", "苍", "玄", "金", "银", "赤",
    )),
    # Vivid botanical/craft colors for plants & artifacts only
    *(Affix(c, "color", ("plant", "artifact")) for c in (
        "朱", "翠", "黛", "碧", "紫", "蓝", "绿",
    )),
    # Four seasons for animals, plants, and scenery (never indoor artifacts like 夏窗棂)
    *(Affix(c, "season", ("animal", "plant", "scenery")) for c in (
        "春", "夏", "秋", "冬",
    )),
    # Weather & celestial light for plants, scenery, animals, and outdoor/poetic artifacts
    *(Affix(c, "season", ("animal", "plant", "scenery")) for c in (
        "晨", "夜", "暮", "晓", "晴", "雨", "风", "霜", "雪", "露", "雾", "云", "星", "月", "霞",
    )),
    *(Affix(c, "season", ("artifact",)) for c in (
        "夜", "暮", "晓", "雨", "风", "霜", "雪", "露", "雾", "云", "星", "月",
    )),
    # Cool/warm qualifiers for plants & scenery only
    *(Affix(c, "season", ("plant", "scenery")) for c in (
        "寒", "暖", "冰",
    )),
    # Geography & natural settings (animals & plants only)
    *(Affix(c, "geo", ("animal", "plant")) for c in (
        "山", "海", "林", "溪", "江", "河", "湖", "谷", "野", "岛",
    )),
    *(Affix(c, "geo", ("plant",)) for c in (
        "泉", "石", "沙",
    )),
    # Directions (outdoor animals, plants, scenery only)
    *(Affix(c, "direction", ("animal", "plant", "scenery")) for c in (
        "南", "北", "东", "西",
    )),
    # Mood & temporal qualifiers
    *(Affix(c, "mood", ("animal", "plant", "scenery")) for c in (
        "清", "静", "远", "孤", "幽", "闲",
    )),
    *(Affix(c, "mood", ("scenery",)) for c in (
        "深",
    )),
    *(Affix(c, "mood", ("plant", "scenery")) for c in (
        "初", "晚", "早",
    )),
    *(Affix(c, "mood", ("plant", "artifact")) for c in (
        "古", "旧", "新",
    )),
)

SUFFIXES: tuple[Affix, ...] = (
    # Literary / persona suffixes
    *(Affix(c, "persona", ("animal", "plant", "scenery", "artifact")) for c in (
        "客", "君", "友", "隐", "生",
    )),
    # Place / sanctuary suffixes (plants, scenery, and artifacts)
    *(Affix(c, "place", ("plant", "scenery", "artifact")) for c in (
        "居", "亭", "轩", "阁", "斋", "堂", "坞", "屿", "渡", "台", "坡", "林", "溪", "谷", "洲", "湾", "桥", "楼", "窗", "院", "园",
    )),
    # Literary & editorial suffixes (never "炉火雪" on artifacts)
    *(Affix(c, "vibe", ("plant", "scenery")) for c in (
        "影", "韵", "风", "雨", "雪", "月", "记", "集", "志",
    )),
    *(Affix(c, "vibe", ("plant", "artifact")) for c in (
        "影", "韵", "笺", "印",
    )),
    *(Affix(c, "vibe", ("scenery",)) for c in (
        "灯",
    )),
)


# Artifacts that belong outdoors or evoke reading/music (eligible for weather prefixes).
WEATHER_FRIENDLY_ARTIFACTS = {
    "青瓷", "白瓷", "琥珀", "琉璃", "水晶", "端砚", "松烟", "宣纸",
    "竹简", "碑帖", "活字", "信笺", "花笺", "诗笺", "书签", "书灯",
    "折扇", "团扇", "纸伞", "斗笠", "蓑衣", "灯笼", "宫灯", "风铃",
    "古琴", "古筝", "琵琶", "竹笛", "长笛", "洞箫", "笙箫", "青衫",
    "白衣", "灯塔", "钟楼", "鼓楼", "凉亭", "水榭", "长廊", "回廊",
    "石桥", "木桥", "拱桥", "古道", "青石", "石阶", "石碑", "渡口",
    "码头", "栈道", "木舟", "扁舟", "画舫", "帆船", "渔舟", "孤舟",
    "茶壶", "茶盏", "盖碗", "飞檐", "玉箫", "船桨", "风帆", "白帆",
    "归帆", "孤帆", "渔火", "灯火", "烛火", "画卷", "书卷", "长卷",
    "手卷", "诗集", "文集", "手札", "尺素", "锦书", "竹书", "玉笛",
    "青灯", "银灯",
}

# Artifacts that pair naturally with place suffixes like "轩/阁/斋/亭".
PLACE_FRIENDLY_ARTIFACTS = {
    "青瓷", "白瓷", "汝窑", "钧窑", "哥窑", "定窑", "龙泉", "紫砂",
    "翡翠", "琥珀", "玛瑙", "琉璃", "水晶", "珍珠", "松石", "端砚",
    "松烟", "宣纸", "竹简", "碑帖", "活字", "花笺", "诗笺", "折扇",
    "纸伞", "灯笼", "风铃", "沙漏", "古琴", "古筝", "琵琶", "竹笛",
    "洞箫", "云锦", "蜀锦", "苏绣", "青衫", "茶壶", "茶盏", "青铜",
    "玉箫", "画卷", "书卷", "丹青", "水墨", "篆刻", "玉笛",
}


BLOCKED_SUBSTRINGS = (
    "黑黑", "白白", "青青", "红红", "黄黄", "绿绿", "蓝蓝",
    "老", "死", "病", "鬼", "杀", "毒", "臭", "屎", "尿", "屁",
    "白痴", "傻", "蠢", "笨", "疯", "癫",
    "东洋", "西洋", "南洋", "北洋",
)


# Instruments shouldn't get vivid colors like "绿二胡" or "紫唢呐".
INSTRUMENT_ARTIFACTS = {
    "陶笛", "古琴", "古筝", "琵琶", "二胡", "月琴", "阮咸", "柳琴",
    "扬琴", "三弦", "竹笛", "长笛", "洞箫", "排箫", "芦笙", "笙箫",
    "编钟", "玉箫", "玉笛",
}


def is_clean_name(name: str) -> bool:
    if not CJK_2_TO_3.fullmatch(name):
        return False
    return not any(bad in name for bad in BLOCKED_SUBSTRINGS)


def stable_shuffle(items: list[str], salt: str) -> list[str]:
    rng = random.Random(
        int(hashlib.sha256(f"{SHUFFLE_SEED}:{salt}".encode("utf-8")).hexdigest(), 16)
    )
    copy = list(items)
    rng.shuffle(copy)
    return copy


def build_pools() -> list[tuple[str, str]]:
    base_words: dict[str, BaseWord] = {}
    for kind, texts in BASE_WORD_SPECS.items():
        for raw in texts:
            text = raw.strip()
            if len(text) != 2 or not is_clean_name(text):
                continue
            if text not in base_words:
                base_words[text] = make_base(text, kind)

    pure_set: set[str] = set(base_words.keys())
    for raw in (*PURE_3CHAR_WORDS, *EXTRA_PURE_2CHAR):
        text = raw.strip()
        if is_clean_name(text):
            pure_set.add(text)

    pure_list = stable_shuffle(sorted(pure_set), "pure")
    seen = set(pure_set)

    prefixed_list: list[str] = []
    for prefix in PREFIXES:
        for word in base_words.values():
            if word.kind not in prefix.allowed_kinds:
                continue
            if prefix.char in word.text:
                continue
            if prefix.category == "color" and word.has_color:
                continue
            if prefix.char in ("朱", "翠", "黛", "碧", "紫", "蓝", "绿") and word.text in INSTRUMENT_ARTIFACTS:
                continue
            if prefix.category == "season" and word.has_season:
                continue
            if prefix.category == "season" and word.kind == "artifact" and word.text not in WEATHER_FRIENDLY_ARTIFACTS:
                continue
            if prefix.category in ("geo", "direction") and word.has_geo:
                continue
            candidate = f"{prefix.char}{word.text}"
            if candidate in seen or not is_clean_name(candidate):
                continue
            seen.add(candidate)
            prefixed_list.append(candidate)

    suffixed_list: list[str] = []
    for suffix in SUFFIXES:
        for word in base_words.values():
            if word.kind not in suffix.allowed_kinds:
                continue
            if suffix.char in word.text:
                continue
            if suffix.category == "place" and word.kind == "artifact" and word.text not in PLACE_FRIENDLY_ARTIFACTS:
                continue
            if suffix.category == "vibe" and suffix.char in SEASON_WEATHER_CHARS and word.has_season:
                continue
            if suffix.category == "place" and suffix.char in GEO_DIR_CHARS and word.has_geo:
                continue
            candidate = f"{word.text}{suffix.char}"
            if candidate in seen or not is_clean_name(candidate):
                continue
            seen.add(candidate)
            suffixed_list.append(candidate)

    combined_tagged = [
        *((name, "prefixed") for name in prefixed_list),
        *((name, "suffixed") for name in suffixed_list),
    ]
    rng = random.Random(
        int(hashlib.sha256(f"{SHUFFLE_SEED}:combined".encode("utf-8")).hexdigest(), 16)
    )
    rng.shuffle(combined_tagged)

    return [
        *((name, "pure") for name in pure_list),
        *combined_tagged,
    ]


def render_sql_part(
    rows: list[tuple[int, str, str]],
    *,
    total_count: int,
    part_index: int,
    total_parts: int,
    include_truncate: bool,
    reset_sequence: bool,
) -> str:
    value_lines = []
    for idx in range(0, len(rows), 6):
        chunk = rows[idx : idx + 6]
        tuples = ", ".join(f"({seq}, '{tier}', '{name}')" for seq, name, tier in chunk)
        value_lines.append(f"  {tuples}")
    values_sql = ",\n".join(value_lines)

    truncate_sql = "truncate table private.profile_name_pool;\n\n" if include_truncate else ""
    seq_sql = (
        "\nselect pg_catalog.setval(\n  'private.profile_name_seq',\n  1,\n  false\n);\n"
        if reset_sequence
        else ""
    )

    return f"""-- Curated 2-3 character reader-name pool (part {part_index}/{total_parts}, {len(rows):,} of {total_count:,} entries).
--
-- Generated by scripts/build_profile_name_pool.py.

{truncate_sql}insert into private.profile_name_pool (seq, tier, name)
values
{values_sql};
{seq_sql}"""


def parse_args() -> argparse.Namespace:
    default_dir = Path(__file__).resolve().parents[1] / "migrations"
    parser = argparse.ArgumentParser()
    parser.add_argument("--migrations-dir", type=Path, default=default_dir)
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    rows = build_pools()
    pure_count = sum(1 for _, tier in rows if tier == "pure")
    prefixed_count = sum(1 for _, tier in rows if tier == "prefixed")
    suffixed_count = sum(1 for _, tier in rows if tier == "suffixed")

    indexed = [(seq, name, tier) for seq, (name, tier) in enumerate(rows, start=1)]
    mid = len(indexed) // 2
    parts = [
        (
            args.migrations_dir / "202612050002_short_reader_name_pool_data_part1.sql",
            indexed[:mid],
            True,
            False,
        ),
        (
            args.migrations_dir / "202612050003_short_reader_name_pool_data_part2.sql",
            indexed[mid:],
            False,
            True,
        ),
    ]

    if not args.dry_run:
        for idx, (path, chunk, do_truncate, do_reset) in enumerate(parts, start=1):
            path.write_text(
                render_sql_part(
                    chunk,
                    total_count=len(indexed),
                    part_index=idx,
                    total_parts=len(parts),
                    include_truncate=do_truncate,
                    reset_sequence=do_reset,
                ),
                encoding="utf-8",
                newline="\n",
            )

    print(
        f"Total {len(rows):,} names: "
        f"pure={pure_count:,}, prefixed={prefixed_count:,}, suffixed={suffixed_count:,}."
    )


if __name__ == "__main__":
    main()
