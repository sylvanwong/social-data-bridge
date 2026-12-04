import { buildFeishuApiPath, feishuRequest } from '@/utils/request'

export const PLATFORM_LABELS = {
  xhs: '小红书',
  douyin: '抖音',
  tiktok: 'TikTok',
  kuaishou: '快手',
  weibo: '微博',
  wechat: '视频号',
  wechat_mp: '公众号',
  bilibili: '哔哩哔哩',
  zhihu: '知乎',
  toutiao: '今日头条',
  tieba: '百度贴吧',
  haokan: '好看视频',
  instagram: 'Instagram',
  facebook: 'Facebook',
  dewu: '得物',
  youtube: 'YouTube',
  x: 'X',
};

export const mapPlatformOptions = (platforms = []) =>
  platforms.map((platform) => ({
    value: platform,
    label: PLATFORM_LABELS[platform] || platform,
  }));

export const fetchPlatformConfigOptions = async (apiKey, name, fallbackOptions = []) => {
  const response = await feishuRequest({
    url: buildFeishuApiPath('/v1/feishu/social/config'),
    method: "get",
    params: { name },
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const res = response.data;
  if (res.sta === 0 && Array.isArray(res.data?.value)) {
    return mapPlatformOptions(res.data.value);
  }
  return [...fallbackOptions];
};
