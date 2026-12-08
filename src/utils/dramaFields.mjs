export const DRAMA_CONTENT_TYPES = [
  { value: 'live_action', label: '真人剧' }, { value: 'comic', label: '漫剧' },
  { value: 'ai_drama', label: 'AI剧' }, { value: 'film_tv', label: '影视剧' },
  { value: 'short_video', label: '短视频' },
];

export function getDramaCommentEntry(scope = '') {
  if (!scope) return { pluginType: 'comment_fetch', fieldSelectionKey: 'comment_fetch_selected_fields_v1', taskStorageKey: 'comment_fetch_stream_task_v1', title: '评论列表获取', inputLabel: '作品链接', payload: {} };
  if (!['series', 'video'].includes(scope)) throw new Error('短剧评论范围无效');
  const pluginType = `drama_${scope}_comments`;
  return {
    pluginType, fieldSelectionKey: `${pluginType}_selected_fields_v1`, taskStorageKey: `${pluginType}_stream_task_v1`,
    title: scope === 'series' ? '整剧剧评' : '单集评论',
    inputLabel: scope === 'series' ? '剧集ID或整剧分享链接' : '单集ID或单集分享链接',
    payload: { social_type: 'hongguo', hongguo_comment_scope: scope },
  };
}

export function createDramaFields(kind, { FieldType, NumberFormatter, DateFormatter }) {
  const numeric = (key, name, integer = true) => ({ key, name, type: FieldType.Number, ...(integer ? { formatter: NumberFormatter.INTEGER } : {}) });
  const common = [
    { key: 'series_id', name: '剧集ID', required: true }, { key: 'title', name: '剧名' },
    { key: 'series_url', name: '剧集链接', type: FieldType.Url, allowedTypes: [FieldType.Url, FieldType.Text] }, { key: 'social_type', name: '平台' },
    { key: 'description', name: '剧情简介' }, { key: 'cover_image_url', name: '封面链接', type: FieldType.Url, allowedTypes: [FieldType.Url, FieldType.Text] },
    { key: 'tags', name: '题材标签', type: FieldType.MultiSelect }, numeric('total_episode_count', '总集数'),
    numeric('play_count', '播放量'), numeric('collect_count', '收藏数'),
  ];
  const extracted = { key: 'ctime', name: '提取时间', type: FieldType.DateTime, isTimestamp: true,
    dateFormat: DateFormatter.DATE_TIME, allowedTypes: [FieldType.DateTime, FieldType.Text] };
  const fields = kind === 'episodes' ? [
    { key: 'video_id', name: '单集ID', required: true }, { key: 'series_id', name: '剧集ID' },
    { key: 'series_title', name: '剧名' }, numeric('episode_number', '集数'), { key: 'title', name: '分集标题' },
    { key: 'social_type', name: '平台' },
  ] : kind === 'search' ? [...common, { key: 'actors', name: '演员' }, numeric('rating', '评分', false), { key: 'hot_score_text', name: '热度原文' }]
    : kind === 'detail' ? [...common, numeric('hot_score', '热度值'), { key: 'episodes_info', name: '分集信息', defaultSelected: false }] : null;
  if (!fields) throw new Error('短剧输出类型无效');
  return [...fields, extracted].map(field => ({ type: FieldType.Text, defaultSelected: true, ...field }));
}

export function createDramaCommentFields(scope, { FieldType, NumberFormatter, DateFormatter }, { includeLegacyFields = false } = {}) {
  const entry = getDramaCommentEntry(scope);
  const field = (key, name, extras = {}) => ({ key, name, type: FieldType.Text, defaultSelected: true,
    getValue: item => item?.[key] ?? '', ...extras });
  const count = (key, name) => field(key, name, { type: FieldType.Number, formatter: NumberFormatter.INTEGER,
    getValue: item => item?.[key] == null || item[key] === '' ? null : Number(item[key]) });
  return [
    field('cid', '评论ID', { required: true }), field('reply_id', '上级评论ID'),
    field('note_id', scope === 'series' ? '剧集ID' : '单集ID'),
    ...(includeLegacyFields ? [field('note_url', scope === 'series' ? '剧集链接' : '单集链接', { type: FieldType.Url })] : []),
    field('social_type', '平台', { getValue: () => '红果' }), field('comment_scope', '评论范围', { getValue: item => item?.comment_scope || entry.title }),
    field('text', '评论内容'), field('nickname', '评论者名称'), field('uid', '评论者ID'),
    field('avatar', '评论者头像'),
    ...(includeLegacyFields ? [field('ip_label', 'IP属地')] : []),
    count('digg_count', '点赞数'), count('reply_comment_total', '回复数'),
    ...(scope === 'series' ? [field('rating', '剧评评分', { type: FieldType.Number, getValue: item => item?.rating ?? null })] : []),
    field('t_create', '评论时间', { type: FieldType.DateTime, dateFormat: DateFormatter.DATE_TIME,
      getValue: item => item?.t_create == null || item.t_create === '' ? null : item.t_create * 1000 }),
  ];
}

const requireId = (value, name) => {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) throw new Error(`短剧结果缺少有效的${name}字符串`);
  return value;
};
const formatEpisodeInfo = episodes => {
  if (episodes == null) return '';
  if (!Array.isArray(episodes)) throw new Error('短剧分集结果格式错误');
  return episodes.map(episode => [
    episode.episode_number == null ? '' : `第${episode.episode_number}集`,
    `单集ID：${requireId(episode.video_id, '单集ID')}`,
  ].filter(Boolean).join('｜')).join('\n');
};
export function normalizeDramaItem(kind, item) {
  requireId(item?.series_id, '剧集ID');
  const { episodes, ...series } = item;
  return { ...series, series_url: item.series_url || '', social_type: '红果',
    actors: Array.isArray(item.actors) ? item.actors.join('、') : item.actors ?? '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    ...(kind === 'detail' ? { episodes_info: episodes === undefined ? item.episodes_info ?? '' : formatEpisodeInfo(episodes) } : {}),
  };
}
export function normalizeDramaEpisodes(detail) {
  requireId(detail?.series_id, '剧集ID');
  if (!Array.isArray(detail.episodes)) throw new Error('短剧分集结果格式错误');
  return detail.episodes.map(item => ({ ...item, video_id: requireId(item.video_id, '单集ID'),
    series_id: detail.series_id, series_title: detail.title ?? '', title: item.title ?? '', social_type: '红果', ctime: detail.ctime,
  }));
}
export function buildDramaSearchRequest(form) {
  const keyword = String(form.keyword || '').trim();
  if (!keyword) throw new Error('请输入短剧关键词');
  const pages = form.range === 'all' ? 0 : form.pages;
  if (form.range !== 'all' && (!Number.isInteger(pages) || pages < 1 || pages > 50)) throw new Error('短剧获取页数须为1到50的整数');
  const contentTypes = form.contentTypes || [];
  if (!Array.isArray(contentTypes) || new Set(contentTypes).size !== contentTypes.length
    || contentTypes.some(value => !DRAMA_CONTENT_TYPES.some(item => item.value === value))) throw new Error('请选择有效的短剧内容类型');
  return { keyword, pages, filter_config: { content_types: [...contentTypes] } };
}
