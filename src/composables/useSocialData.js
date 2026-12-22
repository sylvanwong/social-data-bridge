import { nextTableName } from '../utils/tableNames.mjs';
import { matchWrittenAppendRows, readTableRecords } from '../utils/taskWriteState.mjs';
import { resolveWritableField } from "../utils/tableFields.js";
import { bitable, DateFormatter, FieldType, NumberFormatter } from "@lark-base-open/js-sdk";
import { ElMessage } from "element-plus";
import { ref, onUnmounted } from "vue";
import request, { buildFeishuApiPath, buildFeishuApiUrl } from '@/utils/request'

export const FIELD_MAPPING = [
  { key: 'aweme_id', name: '视频编号', type: FieldType.Text, defaultSelected: true, required: true },
  { key: 'title', name: '视频标题', type: FieldType.Text, defaultSelected: true },
  { key: 'tags', name: '标签', type: FieldType.MultiSelect, defaultSelected: true },
  { key: 'user_id', name: '用户ID', type: FieldType.Text, defaultSelected: true },
  { key: 'nickname', name: '作者名称', legacyNames: ['作者'], type: FieldType.Text, defaultSelected: true },
  { key: "profile_url", name: "作者主页链接", type: FieldType.Url, defaultSelected: true},
  { key: 'avatar', name: '博主头像', type: FieldType.Text, defaultSelected: true },
  { key: 'note_type', name: '笔记类型', type: FieldType.Text, defaultSelected: true },
  { key: 'digg_count', name: '点赞数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'comment_count', name: '评论数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'collect_count', name: '收藏数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'share_count', name: '分享数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'social_type', name: '平台', type: FieldType.Text, defaultSelected: true },
  { key: 'share_url', name: '视频链接', type: FieldType.Url, defaultSelected: true },
  { key: 'play_url', name: '下载链接', type: FieldType.Text, defaultSelected: true },
  { key: 'cover_url', name: '封面', type: FieldType.Text, defaultSelected: true },
  { key: 'duration', name: '时长', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'create_time', name: '发布时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'last_update_time', name: '最后更新时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'ctime', name: '提取时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
];

export const KEYWORD_SEARCH_FIELD_MAPPING = [
  { key: 'nickname', name: '作者名称', legacyNames: ['作者'], type: FieldType.Text, defaultSelected: true },
  { key: 'user_id', name: '作者ID', legacyNames: ['用户ID'], type: FieldType.Text, defaultSelected: true },
  { key: 'profile_url', name: '作者主页链接', type: FieldType.Url, defaultSelected: true },
  { key: 'avatar', name: '作者头像', legacyNames: ['博主头像'], type: FieldType.Text, defaultSelected: true },
  { key: 'social_type', name: '平台', type: FieldType.Text, defaultSelected: true },
  { key: 'aweme_id', name: '作品ID', legacyNames: ['视频编号'], type: FieldType.Text, defaultSelected: true, required: true },
  { key: 'note_type', name: '作品类型', legacyNames: ['笔记类型'], type: FieldType.Text, defaultSelected: true },
  { key: 'is_goods_note', name: '是否带货', hint: '仅小红书', type: FieldType.Text, defaultSelected: false },
  { key: 'title', name: '标题', legacyNames: ['视频标题'], type: FieldType.Text, defaultSelected: true },
  { key: 'content', name: '正文', valueKeys: ['content', 'desc', 'description'], type: FieldType.Text, defaultSelected: true },
  { key: 'tags', name: '标签', type: FieldType.MultiSelect, defaultSelected: true },
  { key: 'duration', name: '视频时长', legacyNames: ['时长'], type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'digg_count', name: '点赞数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'comment_count', name: '评论数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'collect_count', name: '收藏数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'share_count', name: '分享数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'share_url', name: '作品链接', legacyNames: ['视频链接'], type: FieldType.Url, defaultSelected: true },
  { key: 'cover_url', name: '封面链接', legacyNames: ['封面'], type: FieldType.Text, defaultSelected: true },
  { key: 'cover_attachment', name: '封面附件', type: FieldType.Attachment, defaultSelected: true, getUrls: (item) => item?.cover_url ? [item.cover_url] : [], getFileName: () => 'cover' },
  { key: 'play_url', name: '下载链接', type: FieldType.Text, defaultSelected: true },
  { key: 'create_time', name: '发布时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'last_update_time', name: '更新时间', legacyNames: ['最后更新时间'], type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'ctime', name: '提取时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
];

export const PROFILE_FIELD_MAPPING = [
  { key: 'nickname', name: '作者名称', legacyNames: ['作者'], type: FieldType.Text, defaultSelected: true },
  { key: 'user_id', name: '作者ID', legacyNames: ['用户ID'], type: FieldType.Text, defaultSelected: true },
  { key: 'profile_url', name: '作者主页链接', type: FieldType.Url, defaultSelected: true },
  { key: 'avatar', name: '作者头像', legacyNames: ['博主头像'], type: FieldType.Text, defaultSelected: true },
  { key: 'social_type', name: '平台', type: FieldType.Text, defaultSelected: true },
  { key: 'aweme_id', name: '作品ID', legacyNames: ['视频编号'], type: FieldType.Text, defaultSelected: true, required: true },
  { key: 'note_type', name: '作品类型', legacyNames: ['笔记类型'], type: FieldType.Text, defaultSelected: true },
  { key: 'is_goods_note', name: '是否带货', hint: '仅小红书', type: FieldType.Text, defaultSelected: false },
  { key: 'title', name: '标题', legacyNames: ['视频标题'], type: FieldType.Text, defaultSelected: true },
  { key: 'content', name: '正文', type: FieldType.Text, defaultSelected: true },
  { key: 'tags', name: '标签', type: FieldType.MultiSelect, defaultSelected: true },
  { key: 'duration', name: '视频时长', legacyNames: ['时长'], type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'digg_count', name: '点赞数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'comment_count', name: '评论数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'collect_count', name: '收藏数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'share_count', name: '分享数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'share_url', name: '作品链接', legacyNames: ['视频链接'], type: FieldType.Url, defaultSelected: true },
  { key: 'cover_url', name: '封面链接', legacyNames: ['封面'], type: FieldType.Text, defaultSelected: true },
  { key: 'cover_attachment', name: '封面附件', type: FieldType.Attachment, defaultSelected: false, getUrls: (item) => item?.cover_url ? [item.cover_url] : [], getFileName: () => 'cover' },
  { key: 'play_url', name: '下载链接', type: FieldType.Text, defaultSelected: true },
  { key: 'create_time', name: '发布时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'last_update_time', name: '更新时间', legacyNames: ['最后更新时间'], type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
  { key: 'ctime', name: '提取时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
];

// 作者搜索和作者信息使用同一组统一字段。user_id 作为作者搜索的稳定唯一键。
export const BLOGGER_FIELD_MAPPING = [
  { key: 'nickname', name: '作者名称', legacyNames: ['作者'], type: FieldType.Text, defaultSelected: true },
  { key: 'uid', name: '作者账号', type: FieldType.Text, defaultSelected: true },
  { key: 'user_id', name: '作者ID', legacyNames: ['用户ID'], type: FieldType.Text, defaultSelected: true, required: true },
  { key: 'profile_url', name: '作者主页链接', type: FieldType.Url, defaultSelected: true },
  { key: 'avatar', name: '作者头像', legacyNames: ['博主头像'], type: FieldType.Text, defaultSelected: true },
  { key: 'signature', name: '个人简介', type: FieldType.Text, defaultSelected: true },
  { key: 'follower_count', name: '粉丝数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'following_count', name: '关注数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'total_favorited', name: '获赞数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'aweme_count', name: '作品数', type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER },
  { key: 'verified', name: '认证状态', type: FieldType.Text, defaultSelected: true },
  { key: 'verification_category', name: '认证类型', type: FieldType.Text, defaultSelected: true },
  { key: 'social_type', name: '平台', type: FieldType.Text, defaultSelected: true },
  { key: 'ip_location', name: 'IP属地', type: FieldType.Text, defaultSelected: true },
  { key: 'ctime', name: '提取时间', type: FieldType.DateTime, defaultSelected: true, isTimestamp: true, dateFormat: DateFormatter.DATE_TIME },
];

export const FIELD_TYPE_NAME = {
  [FieldType.Text]: '文本',
  [FieldType.Number]: '数字',
  [FieldType.SingleSelect]: '单选',
  [FieldType.MultiSelect]: '多选',
  [FieldType.DateTime]: '日期时间',
  [FieldType.Url]: '链接',
  [FieldType.Attachment]: '附件',
};

const getAllowedFieldTypes = (config) => {
  if (Array.isArray(config.allowedTypes)) return config.allowedTypes;
  if (config.type === FieldType.Number) {
    return [FieldType.Number, FieldType.Text];
  }
  if (config.key === 'nickname' || config.key === 'note_type' || config.key === 'social_type') {
    return [FieldType.Text, FieldType.SingleSelect];
  }
  if (config.key === 'profile_url' || config.key === 'share_url') {
    return [FieldType.Text, FieldType.Url];
  }
  if (config.key === 'tags') {
    return [FieldType.Text, FieldType.MultiSelect];
  }
  return [config.type];
};

const isFieldTypeCompatible = (fieldType, config) => {
  return getAllowedFieldTypes(config).includes(fieldType);
};

const getExpectedFieldTypeName = (config) => {
  return getAllowedFieldTypes(config)
    .map(type => FIELD_TYPE_NAME[type] || type)
    .join('、');
};

const normalizeTextCompatibleValue = (value) => {
  return value ?? "";
};

const normalizeSelectCompatibleValue = (value) => {
  if (!value) {
    return null;
  }
  return String(value).trim() || null;
};

const workTags = item => {
  let tags = item?.tag_names;
  if (tags === undefined) {
    tags = typeof item?.tags === 'string' ? item.tags.split(',') : item?.tags;
  }
  if (!Array.isArray(tags)) return [];
  return tags.map(tag => typeof tag === 'string' ? tag.trim() : '').filter(Boolean);
};

const ensureTagOptions = async (field, list, config, fieldType, assertActive) => {
  if (config.key !== 'tags' || fieldType !== FieldType.MultiSelect) {
    return null;
  }

  const tagSet = new Set();
  for (const item of list) {
    for (const tag of workTags(item)) {
      tagSet.add(tag);
    }
  }

  if (tagSet.size === 0) {
    return new Map();
  }

  const existingOptions = await field.getOptions();
  const existingNames = new Set(existingOptions.map(option => option.name));
  const missingOptions = [...tagSet]
    .filter(tag => !existingNames.has(tag))
    .map(tag => ({ name: tag }));

  if (missingOptions.length > 0) {
    assertActive?.();
    await field.addOptions(missingOptions);
  }

  const latestOptions = await field.getOptions();
  return new Map(latestOptions.map(option => [option.name, option.id]));
};

const normalizeTagsCompatibleValue = (tags, fieldType, tagOptionIdMap = null) => {
  if (fieldType === FieldType.MultiSelect) {
    if (!tagOptionIdMap) {
      return tags.length ? tags : [];
    }

    const optionValues = tags
      .map(tag => {
        const optionId = tagOptionIdMap.get(tag);
        return optionId ? { id: optionId, text: tag } : null;
      })
      .filter(Boolean);

    return optionValues.length ? optionValues : [];
  }

  return tags.join(',');
};

const ATTACHMENT_DOWNLOAD_TIMEOUT = 30000;
const ATTACHMENT_DOWNLOAD_CONCURRENCY = 3;
let activeAttachmentDownloads = 0;
const attachmentDownloadWaiters = [];

const withAttachmentDownloadSlot = async (download) => {
  while (activeAttachmentDownloads >= ATTACHMENT_DOWNLOAD_CONCURRENCY) {
    await new Promise(resolve => attachmentDownloadWaiters.push(resolve));
  }
  activeAttachmentDownloads += 1;
  try {
    return await download();
  } finally {
    activeAttachmentDownloads -= 1;
    const next = attachmentDownloadWaiters.shift();
    next?.();
  }
};

const isXhsCover = (config, item) => config.key === 'cover_attachment' && item?.social_type === 'xhs';

const httpToHttps = (url) => typeof url === 'string' ? url.replace(/^http:\/\//i, 'https://') : url;

const getAttachmentUrls = (config, item) => {
  let urls = config.getUrls?.(item) || [];
  if (typeof urls === 'string') urls = [urls];
  if (!Array.isArray(urls)) return [];
  return urls.filter(url => typeof url === 'string' && url).map(httpToHttps);
};

const getAttachmentFileName = (url, baseName, index, total) => {
  const extension = url.match(/\.([a-zA-Z0-9]{2,5})(?:\?|$)/)?.[1];
  const prefix = total > 1 ? `${index + 1}_` : '';
  return `${prefix}${baseName || 'attachment'}.${extension || 'jpg'}`;
};

const getBlobExtension = (blob) => ({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heic',
}[String(blob.type || '').split(';')[0].trim().toLowerCase()]);

const downloadAttachmentAsFile = async (url, fileName, apiKey, coverPlatform = '', assertActive) => withAttachmentDownloadSlot(async () => {
  assertActive?.();
  const xhsCover = coverPlatform === 'xhs';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ATTACHMENT_DOWNLOAD_TIMEOUT);
  const proxyParams = new URLSearchParams({ url, file_name: fileName });
  if (xhsCover) proxyParams.set('image_mode', 'xhs_cover');
  else if (coverPlatform === 'dewu') proxyParams.set('image_mode', 'dewu_cover');
  const proxyUrl = buildFeishuApiUrl(`${buildFeishuApiPath('/v1/feishu/xhs_download_proxy')}?${proxyParams.toString()}`);
  const download = async (requestUrl, useProxy = false) => {
    assertActive?.();
    const response = await fetch(requestUrl, {
      signal: controller.signal,
      ...(useProxy ? { headers: { authorization: `Bearer ${apiKey}` } } : {}),
    });
    if (!response.ok) throw new Error(`下载失败: HTTP ${response.status}`);
    const blob = await response.blob();
    const extension = getBlobExtension(blob);
    const normalizedName = extension ? fileName.replace(/\.[a-zA-Z0-9]{2,5}$/, `.${extension}`) : fileName;
    return new File([blob], normalizedName, { type: blob.type || 'application/octet-stream' });
  };

  try {
    if (xhsCover || coverPlatform === 'dewu') return await download(proxyUrl, true);
    try {
      return await download(url);
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`附件下载超时（${ATTACHMENT_DOWNLOAD_TIMEOUT / 1000} 秒）`);
      return await download(proxyUrl, true);
    }
  } finally {
    clearTimeout(timeoutId);
  }
});

const createAttachmentFiles = async (config, item, apiKey, onDownloadFailure, assertActive) => {
  const urls = getAttachmentUrls(config, item);
  const coverPlatform = config.key === 'cover_attachment' ? item?.social_type : '';
  const results = await Promise.allSettled(urls.map((url, index) =>
    downloadAttachmentAsFile(url, getAttachmentFileName(url, config.getFileName?.(item), index, urls.length), apiKey, coverPlatform, assertActive)
  ));
  assertActive?.();

  return results.flatMap(result => {
    if (result.status === 'fulfilled') return [result.value];
    onDownloadFailure?.(result.reason);
    console.warn('附件下载失败，跳过附件写入:', result.reason);
    return [];
  });
};

const uploadAttachmentFilesInBatch = async (entries, assertActive) => {
  const files = entries.flatMap(entry => entry.files);
  if (!files.length) {
    return;
  }

  assertActive?.();
  const tokens = await bitable.base.batchUploadFile(files);
  if (!Array.isArray(tokens) || tokens.length !== files.length) {
    throw new Error('附件批量上传返回的 token 数量不匹配');
  }

  let offset = 0;
  for (const entry of entries) {
    const uploadedFiles = entry.files.map((file, index) => ({
      name: file.name,
      size: file.size,
      type: file.type,
      token: tokens[offset + index],
      timeStamp: file.lastModified || Date.now(),
    }));
    entry.target.set(entry.item, uploadedFiles);
    offset += entry.files.length;
  }
};

// Download the page continuously; upload groups as they become ready.
// Only one SDK upload is in flight, while downloads keep their three-slot limit.
const prepareAttachmentPipeline = async (entries, apiKey, metrics = null, uploadBatchSize = 10, assertActive, onProgress) => {
  const startedAt = performance.now();
  let uploadMs = 0;
  let attachmentCount = 0;
  let attachmentBytes = 0;
  let downloadRetryCount = 0;
  let downloaded = 0;
  let uploaded = 0;
  const reportProgress = () => {
    assertActive?.();
    if (entries.length) onProgress?.(`正在处理附件，下载处理 ${downloaded}/${entries.length} 项，上传处理 ${uploaded}/${entries.length} 项`);
  };
  reportProgress();
  const downloads = entries.map(async (entry) => {
    const expected = getAttachmentUrls(entry.config, entry.item).length;
    let files = [];
    let failureReason = '';
    // 下载不完整时不生成空附件单元格，否则更新会清空原文件。
    for (let attempt = 0; attempt < 3 && files.length !== expected; attempt += 1) {
      assertActive?.();
      if (attempt > 0) downloadRetryCount += 1;
      files = await createAttachmentFiles(entry.config, entry.item, apiKey, error => {
        failureReason = error?.name === 'AbortError' ? '下载超时' : (error?.message || '网络请求失败');
      }, assertActive);
      if (files.length !== expected && attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    if (files.length !== expected) {
      if (!metrics) throw Object.assign(new Error(`${entry.config.name || '附件'}下载失败，本批尚未写入`), { stopPolling: true });
      const workId = entry.item?.aweme_id || entry.item?._id || entry.item?.id || 'unknown';
      throw new Error(`测试图片下载不完整：作品 ${workId}，期望 ${expected} 张，成功 ${files.length} 张，已尝试 3 次；${failureReason}`);
    }
    attachmentCount += files.length;
    attachmentBytes += files.reduce((sum, file) => sum + file.size, 0);
    downloaded += 1;
    reportProgress();
    return { ...entry, files };
  });
  // Attach rejection handlers to every group immediately, even when an earlier
  // group is still uploading. Wait for all downloads before propagating errors.
  const groups = [];
  for (let offset = 0; offset < downloads.length; offset += uploadBatchSize) {
    groups.push(Promise.all(downloads.slice(offset, offset + uploadBatchSize)).then(
      value => ({ value }), error => ({ error })
    ));
  }
  let downloadMs = 0;
  const downloadDone = Promise.allSettled(downloads).then(() => {
    downloadMs = performance.now() - startedAt;
  });
  const uploadDone = (async () => {
    for (const group of groups) {
      const { value, error } = await group;
      if (error) throw error;
      const uploadStartedAt = performance.now();
      await uploadAttachmentFilesInBatch(value, assertActive);
      uploaded += value.length;
      reportProgress();
      uploadMs += performance.now() - uploadStartedAt;
    }
  })();
  const results = await Promise.allSettled([downloadDone, uploadDone]);
  if (results[1].status === 'rejected') throw results[1].reason;
  if (metrics) Object.assign(metrics, {
    downloadMs, uploadMs, attachmentCount, attachmentBytes,
    attachmentPipelineMs: performance.now() - startedAt,
    uploadBatchSize,
    attachmentMode: 'pipeline',
    downloadRetryCount,
  });
};

const normalizeCellValue = async (table, field, value, config, fieldType, extra = {}, item, apiKey) => {
  if (config.type === FieldType.Attachment) {
    const files = extra.preloadedFiles?.has(item)
      ? extra.preloadedFiles.get(item)
      : await createAttachmentFiles(config, item, apiKey);
    return files.length === 1 ? files[0] : files;
  }

  let nextValue = value;
  if ((fieldType === FieldType.Number || fieldType === FieldType.DateTime) && (nextValue == null || nextValue === '')) {
    return null;
  }
  if (config.isTimestamp && nextValue != null && nextValue !== '') {
    nextValue = nextValue * 1000;
    if (fieldType === FieldType.Text) {
      const beijingTime = new Date(nextValue + 8 * 60 * 60 * 1000);
      return Number.isNaN(beijingTime.getTime()) ? '' : beijingTime.toISOString().slice(0, 19).replace('T', ' ');
    }
  }

  if ((config.allowedTypes?.includes(FieldType.SingleSelect) || config.key === 'nickname' || config.key === 'note_type' || config.key === 'social_type') && fieldType === FieldType.SingleSelect) {
    return normalizeSelectCompatibleValue(nextValue);
  }

  if (config.key === 'is_goods_note') {
    return nextValue === true ? '是' : nextValue === false ? '否' : '';
  }

  if (config.key === 'verified' && fieldType === FieldType.Text) {
    return nextValue === true ? '已认证' : nextValue === false ? '未认证' : String(nextValue ?? '');
  }

  if (config.key === 'tags') {
    return normalizeTagsCompatibleValue(workTags(item), fieldType, extra.tagOptionIdMap);
  }

  if (config.type === FieldType.Number && fieldType === FieldType.Text) {
    return String(nextValue ?? '');
  }

  return normalizeTextCompatibleValue(nextValue);
};

export const applyFieldDisplayConfig = async (field, config, assertActive) => {
  assertActive?.();
  const fieldType = await field.getType();
  assertActive?.();
  if (config.formatter && fieldType === FieldType.Number) {
    assertActive?.();
    await field.setFormatter(config.formatter);
  }
  if (config.dateFormat && fieldType === FieldType.DateTime) {
    assertActive?.();
    await field.setDateFormat(config.dateFormat);
  }
};

const getFieldCandidateNames = (config) => [config.name, ...(config.legacyNames || [])];

const resolveFieldMetaByConfig = (fieldMetaMap, config) => {
  for (const candidateName of getFieldCandidateNames(config)) {
    const fieldMeta = fieldMetaMap.get(candidateName);
    if (fieldMeta) {
      return {
        matchedName: candidateName,
        fieldMeta
      };
    }
  }

  return null;
};

const normalizeUniqueKeyPart = (value) => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(normalizeUniqueKeyPart).filter(Boolean).join(',');
  if (typeof value === 'object') return normalizeUniqueKeyPart(value.text ?? value.name ?? value.value ?? '');
  return String(value).trim();
};

const buildWorkUniqueKey = (awemeId) => normalizeUniqueKeyPart(awemeId);

const chunkRecords = (records, size = 200) => {
  const chunks = [];
  for (let index = 0; index < records.length; index += size) {
    chunks.push(records.slice(index, index + size));
  }
  return chunks;
};

export const showErrorMsg = (message) => {
  ElMessage({ message, type: "error", plain: true, duration: 3000 });
};

const normalizeTableName = (value) => {
  const fallback = '社媒数据助手';
  const normalized = String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return (normalized || fallback).slice(0, 80);
};

export const createSequentialTable = async (baseTableName, assertActive) => {
  try {
    const safeBaseTableName = normalizeTableName(baseTableName);
    const existingTables = await bitable.base.getTableMetaList();
    const name = nextTableName(safeBaseTableName, existingTables.map(table => table.name));
    assertActive?.();
    return await bitable.base.addTable({ name });
  } catch (error) {
    console.error("获取表格序号失败：", error);
    throw error;
  }
};

export const setupTableFields = async (tableId, selectedFieldKeys = [], fieldMapping = FIELD_MAPPING, onProgress = null, assertActive) => {
  const newTable = await bitable.base.getTable(tableId);
  assertActive?.();
  await bitable.ui.switchToTable(tableId);
  const first_field = await newTable.getField('文本');
  const activeFieldMapping = getActiveFieldMapping(selectedFieldKeys, fieldMapping);
  for (const [index, config] of activeFieldMapping.entries()) {
    onProgress?.(`正在创建字段 ${index + 1}/${activeFieldMapping.length}：${config.name}...`);
    assertActive?.();
    if (index === 0 && first_field) {
      await newTable.setField(first_field.id, { type: config.type, name: config.name });
    } else {
      await newTable.addField({ type: config.type, name: config.name });
    }
  }

  onProgress?.('正在设置字段格式...');
  for (const config of activeFieldMapping) {
    try {
      const field = await newTable.getField(config.name);
      if (field) {
        await applyFieldDisplayConfig(field, config, assertActive);
      }
    } catch (error) {
      console.error(`设置字段 ${config.name} 格式失败:`, error);
    }
  }
};

export const validateTableFields = async (tableId, selectedFieldKeys = [], fieldMapping = FIELD_MAPPING, options = {}) => {
  try {
    if ((options.fieldMappings || []).some(item => !item.source_key || !item.target_field_id)) throw new Error('请完成字段映射，或删除未完成的映射');
    options.assertActive?.();
    options.onProgress?.('正在检查目标表字段...');
    const activeTable = await bitable.base.getTableById(tableId);
    options.assertActive?.();
    const fieldMetaList = await activeTable.getFieldMetaList();
    options.assertActive?.();
    const fieldMetaByName = new Map(fieldMetaList.map(meta => [meta.name, meta]));
    const fieldMetaById = new Map(fieldMetaList.map(meta => [meta.id, meta]));
    const explicitMappings = new Map(
      (options.fieldMappings || [])
        .filter(item => item?.source_key && item?.target_field_id)
        .map(item => [item.source_key, item])
    );
    const activeFieldMapping = getActiveFieldMapping(selectedFieldKeys, fieldMapping);
    if (options.writeMode === 'upsert') {
      for (const key of [options.uniqueKey || 'aweme_id']) {
        const config = fieldMapping.find(item => item.key === key);
        if (config && !activeFieldMapping.some(item => item.key === key)) activeFieldMapping.push(config);
      }
    }

    const fieldList = [];
    const missingFields = [];
    for (const config of activeFieldMapping) {
      const explicitMapping = explicitMappings.get(config.key);
      const matchedField = explicitMapping?.target_field_id
        ? { fieldMeta: fieldMetaById.get(explicitMapping.target_field_id) }
        : resolveFieldMetaByConfig(fieldMetaByName, config);
      if (explicitMapping?.target_field_id && !matchedField.fieldMeta) {
        throw new Error(`字段“${config.name}”映射的目标字段不存在`);
      }
      if (!matchedField?.fieldMeta?.id) {
        // 显式映射的字段由 target_field_id 指定，不能按源字段名自动补列。
        if (!explicitMapping) missingFields.push(config);
        continue;
      }
      const field = await activeTable.getFieldById(matchedField.fieldMeta.id);
      options.assertActive?.();
      fieldList.push({ field, config });
    }

    for (const item of fieldList) {
      if (item.field) {
        const fieldType = await item.field.getType();
        options.assertActive?.();
        item.fieldType = fieldType;
        if (!isFieldTypeCompatible(fieldType, item.config)) {
          const message = `输出字段"${item.config.name}" 类型不匹配，仅支持${getExpectedFieldTypeName(item.config)}类型，请修正目标字段类型后重试`;
          if (options.throwOnError) throw new Error(message);
          ElMessage({ message, type: 'error', plain: true, duration: 8000 });
          return false;
        }
      }
    }

    if (missingFields.length) {
      options.onProgress?.(`正在创建字段（共 ${missingFields.length} 个）...`);
    }
    let createdFieldCount = 0;
    for (const config of missingFields) {
      try {
        options.onProgress?.(`正在创建字段 ${createdFieldCount + 1}/${missingFields.length}：${config.name}...`);
        options.assertActive?.();
        const newField = { type: config.type, name: config.name };
        if (options.formatFieldsOnCreate) {
          // 格式随列一起创建，建列响应丢失时重试也无需改动已有列。
          if (config.type === FieldType.Number && config.formatter) {
            newField.property = { formatter: config.formatter };
          } else if (config.type === FieldType.DateTime && config.dateFormat) {
            newField.property = { dateFormat: config.dateFormat };
          }
        }
        await activeTable.addField(newField);
      } catch (error) {
        options.assertActive?.();
        const message = `添加字段 "${config.name}" 失败`;
        if (options.throwOnError) throw new Error(`${message}${error?.message ? `：${error.message}` : ''}`);
        ElMessage({ message, type: 'error', plain: true, duration: 5000 });
        return false;
      }
      options.assertActive?.();
      createdFieldCount++;
    }

    if (missingFields.length > 0) {
      const message = `已自动添加 ${missingFields.length} 个字段${options.successMessageSuffix || ''}`;
      if (options.onProgress) options.onProgress(message);
      else if (!options.throwOnError) ElMessage({ message, type: 'success', plain: true, duration: 3000 });
    }

    options.assertActive?.();
    if (!options.formatFieldsOnCreate) {
      const refreshedFieldMetaList = await activeTable.getFieldMetaList();
      options.assertActive?.();
      const refreshedFieldMetaByName = new Map(refreshedFieldMetaList.map(meta => [meta.name, meta]));
      const refreshedFieldMetaById = new Map(refreshedFieldMetaList.map(meta => [meta.id, meta]));
      for (const config of activeFieldMapping) {
        const explicitMapping = explicitMappings.get(config.key);
        const matchedField = explicitMapping?.target_field_id
          ? { fieldMeta: refreshedFieldMetaById.get(explicitMapping.target_field_id) }
          : resolveFieldMetaByConfig(refreshedFieldMetaByName, config);
        const fieldId = matchedField?.fieldMeta?.id;
        if (!fieldId) continue;
        options.assertActive?.();
        const field = await activeTable.getFieldById(fieldId);
        options.assertActive?.();
        try {
          await applyFieldDisplayConfig(field, config, options.assertActive);
        } catch (error) {
          if (error?.stopPolling || error?.cancelled) throw error;
          console.error(`设置字段 ${config.name} 格式失败:`, error);
        }
      }
    }

    const availableFieldList = [...fieldList, ...missingFields.map(config => ({ field: true, config }))];
    if (availableFieldList.length === 0) {
      if (options.throwOnError) throw new Error('所选表格没有可写入字段');
      showErrorMsg("所选表格没有可写入字段");
      return false;
    }

    return true;
  } catch (error) {
    if (!error?.stopPolling && !error?.cancelled) options.assertActive?.();
    if (options.throwOnError) throw error;
    console.error("验证表格字段时出错:", error);
    showErrorMsg(error?.response?.data?.msg || error?.message || "验证表格字段失败，请稍后重试");
    return false;
  }
};

export const getDefaultSelectedFieldKeys = (fieldMapping = FIELD_MAPPING) => fieldMapping
  .filter(field => field.defaultSelected || field.required)
  .map(field => field.key);

export const getActiveFieldMapping = (selectedFieldKeys = [], fieldMapping = FIELD_MAPPING) => {
  const selectedKeySet = new Set(selectedFieldKeys);
  return fieldMapping.filter(field => field.required || selectedKeySet.has(field.key));
};

export const useSocialData = (getTableName, api_key, fieldMapping = FIELD_MAPPING) => {
  const loading = ref(false);
  const profileProgress = ref({ text: "", done: false });
  const timer = ref(null);
  let page = 1;
  const page_size = 20;
  let total = 0;
  const upsertIndexCache = new Map();

  const resetParams = () => {
    loading.value = false;
    profileProgress.value = { text: "", done: false };
    page = 1;
    total = 0;
    upsertIndexCache.clear();
  };

  const pollTaskStatus = (task_id, checkFn, onSuccess) => {
    let time = 0;
    timer.value && clearInterval(timer.value);
    timer.value = setInterval(() => {
      time += 3;
      if (time >= 600) {
        clearInterval(timer.value);
        timer.value = null;
        showErrorMsg("获取数据超时，请稍后重试");
        loading.value = false;
      } else {
        checkFn(task_id, onSuccess);
      }
    }, 2000);
  };

  const closeInterval = () => {
    timer.value && clearInterval(timer.value);
    timer.value = null;
  };

  const getList = async (task_id, type, targetTableId = "", selectedFieldKeys = []) => {
    await request({
      url: "/social/api/v1/feishu/post/list",
      method: "post",
      headers: { 'authorization': `Bearer ${api_key}` },
      data: { task_id, page, page_size },
    })
      .then(function (response) {
        let res = response.data;
        if (res.sta == 0) {
          const { count, data } = res.data;
          if (!type) {
            total = Math.ceil(count / page_size);
            createAndWriteData(data, '', task_id, targetTableId, selectedFieldKeys);
          } else if (type == 'next') {
            createAndWriteData(data, type, task_id, targetTableId, selectedFieldKeys);
          }
        } else {
          loading.value = false;
          showErrorMsg(res.msg);
        }
      })
      .catch(function (error) {
        loading.value = false;
        console.log(error);
        showErrorMsg(error.message || '请求失败');
      });
  };

  const createAndWriteData = async (list, type, task_id, targetTableId = "", selectedFieldKeys = [], options = {}) => {
    const metrics = options.measurePerformance ? {
      records: list?.length || 0,
      downloadMs: 0,
      uploadMs: 0,
      writeMs: 0,
      attachmentCount: 0,
      attachmentBytes: 0,
      totalMs: 0,
    } : null;
    const startedAt = metrics ? performance.now() : 0;
    if (!list || list.length == 0) {
      ElMessage({ message: "获取数据异常，请稍后重试", type: "warning", plain: true });
      resetParams();
      return;
    }
    const selectedFieldMapping = getActiveFieldMapping(selectedFieldKeys, fieldMapping);
    if (options.fieldOrder) {
      const order = new Map(options.fieldOrder.map((key, index) => [key, index]));
      selectedFieldMapping.sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size));
    }
    const uniqueKey = options.uniqueKey || 'aweme_id';
    const fallbackUniqueKey = options.fallbackUniqueKey;
    const fallbackConfig = fieldMapping.find(config => config.key === fallbackUniqueKey);
    const needsFallback = !!fallbackUniqueKey && list.some(item => !buildWorkUniqueKey(item?.[uniqueKey]));
    const getUniqueKey = (value, fallbackValue) => {
      const key = buildWorkUniqueKey(value);
      if (key) return fallbackUniqueKey ? `id:${key}` : key;
      const fallback = fallbackUniqueKey ? buildWorkUniqueKey(fallbackValue) : '';
      return fallback ? `fallback:${fallback}` : '';
    };
    const keyConfigs = (options.writeMode === 'upsert' || options.stopAfterCurrentBatch || options.reconcile)
      ? [uniqueKey, ...(needsFallback ? [fallbackUniqueKey] : [])]
        .map(key => fieldMapping.find(config => config.key === key)).filter(Boolean)
      : [];
    const activeFieldMapping = [...selectedFieldMapping];
    for (const keyConfig of keyConfigs) {
      if (!activeFieldMapping.some(config => config.key === keyConfig.key)) {
        activeFieldMapping.push(keyConfig);
      }
    }

    try {
      options.assertActive?.();
      if (needsFallback && !fallbackConfig) throw new Error('备用唯一键字段未配置，无法核对写入结果');
      if ((options.stopAfterCurrentBatch || options.reconcile) && keyConfigs.length && list.some(item => !getUniqueKey(item?.[uniqueKey], item?.[fallbackUniqueKey]))) {
        throw new Error(`${keyConfigs[0].name}缺失，无法安全核对写入结果；已暂停写入，剩余结果仍保留`);
      }
      let resolvedTargetTableId = targetTableId;
      let initializingTable = !!targetTableId && options.initializingTableId === targetTableId && !options.reconcile;
      if (!type && !resolvedTargetTableId) {
        options.onProgress?.('正在创建目标表...');
        const tableName = getTableName(list);
        const { tableId } = await createSequentialTable(tableName, options.assertActive);
        resolvedTargetTableId = tableId;
        initializingTable = true;
        await options.onTargetTableReady?.(tableId);
        await setupTableFields(tableId, activeFieldMapping.map(config => config.key), fieldMapping, options.onProgress, options.assertActive);
      }

      const activeTable = resolvedTargetTableId
        ? await bitable.base.getTableById(resolvedTargetTableId)
        : await bitable.base.getActiveTable();
      options.assertActive?.();
      let fieldMetaList = await activeTable.getFieldMetaList();
      options.assertActive?.();
      let fieldMetaByName = new Map(fieldMetaList.map(meta => [meta.name, meta]));
      let fieldMetaById = new Map(fieldMetaList.map(meta => [meta.id, meta]));
      const explicitMappings = new Map(
        (options.fieldMappings || [])
          .filter(item => item?.source_key && item?.target_field_id)
          .map(item => [item.source_key, item])
      );

      // 只补齐当前任务新建且未完成初始化的表；不重命名已存在字段或替换映射。
      if (initializingTable) {
        for (const config of activeFieldMapping) {
          if (explicitMappings.has(config.key) || resolveFieldMetaByConfig(fieldMetaByName, config)?.fieldMeta?.id) continue;
          options.assertActive?.();
          await activeTable.addField({ type: config.type, name: config.name });
        }
        fieldMetaList = await activeTable.getFieldMetaList();
        fieldMetaByName = new Map(fieldMetaList.map(meta => [meta.name, meta]));
        fieldMetaById = new Map(fieldMetaList.map(meta => [meta.id, meta]));
      }

      if (keyConfigs.length) {
        for (const config of keyConfigs) {
          const explicitMapping = explicitMappings.get(config.key);
          if (explicitMapping?.target_field_id && !fieldMetaById.has(explicitMapping.target_field_id)) {
            throw new Error(`唯一键字段“${config.name}”映射的目标字段不存在`);
          }
          if (!explicitMapping && !resolveFieldMetaByConfig(fieldMetaByName, config)?.fieldMeta?.id) {
            if (options.reconcile) throw new Error(`唯一键字段“${config.name}”不存在，无法核对已有结果，请恢复原字段后重试`);
            options.assertActive?.();
            options.onProgress?.(`正在创建唯一键字段：${config.name}...`);
            await activeTable.addField({ type: config.type, name: config.name });
          }
        }
        fieldMetaList = await activeTable.getFieldMetaList();
        fieldMetaByName = new Map(fieldMetaList.map(meta => [meta.name, meta]));
        fieldMetaById = new Map(fieldMetaList.map(meta => [meta.id, meta]));
      }
      const fieldList = await Promise.all(activeFieldMapping.map(async config => {
        const explicitMapping = explicitMappings.get(config.key);
        const matchedField = explicitMapping?.target_field_id
          ? { matchedName: explicitMapping.target_field_name || '', fieldMeta: fieldMetaById.get(explicitMapping.target_field_id) }
          : resolveFieldMetaByConfig(fieldMetaByName, config);
        const fieldId = matchedField?.fieldMeta?.id;
        if (!fieldId) return { field: null, config };
        try {
          options.assertActive?.();
          const sourceField = await activeTable.getFieldById(fieldId);
          options.assertActive?.();
          const { field, fieldType } = await resolveWritableField(activeTable, sourceField);
          options.assertActive?.();
          return { field, config, fieldType };
        } catch (error) {
          if (options.stopAfterCurrentBatch) throw error;
          console.error(`获取字段失败：${config.name}`, error);
          return { field: null, config };
        }
      }));

      const incompatibleField = fieldList.find(item => item.field && !isFieldTypeCompatible(item.fieldType, item.config));
      if (incompatibleField) {
        if (options.stopAfterCurrentBatch) {
          throw new Error(`字段“${incompatibleField.config.name}”类型不匹配，请修正后${options.appendState && !task_id ? '继续写入' : '恢复任务'}`);
        }
        ElMessage({ plain: true, message: `输出字段"${incompatibleField.config.name}" 类型不匹配，仅支持${getExpectedFieldTypeName(incompatibleField.config)}类型，请修正目标字段类型后重试`, type: 'error', duration: 8000 });
        resetParams();
        return;
      }

      const missingField = fieldList.find(item => !item.field);
      if (options.stopAfterCurrentBatch && missingField) {
        throw new Error(`字段“${missingField.config.name}”不可用，请检查目标表字段后${options.appendState && !task_id ? '继续写入' : '恢复任务'}`);
      }
      const availableFieldList = fieldList.filter(item => !!item.field);
      if (availableFieldList.length === 0) {
        showErrorMsg("所选表格没有可写入字段");
        resetParams();
        return;
      }

      options.assertActive?.();
      await Promise.all(availableFieldList.map(async item => {
        item.extra = {};
        if (item.config.key === 'tags') {
          item.extra.tagOptionIdMap = await ensureTagOptions(item.field, list, item.config, item.fieldType, options.assertActive);
        }
        if (!options.skipFieldDisplayConfig) {
          try {
            await applyFieldDisplayConfig(item.field, item.config, options.assertActive);
          } catch (error) {
            console.error(`设置字段 ${item.config.name} 格式失败:`, error);
          }
        }
      }));

      if (initializingTable) {
        options.assertActive?.();
        await options.onTableInitialized?.();
      }

      const attachmentEntries = [];
      for (const fieldItem of availableFieldList) {
        if (fieldItem.config.type !== FieldType.Attachment) continue;
        const attachmentItems = options.attachmentPipeline ? list : list.filter(item => isXhsCover(fieldItem.config, item));
        if (!attachmentItems.length) continue;
        fieldItem.extra.preloadedFiles = new Map();
        for (const item of attachmentItems) {
          attachmentEntries.push({ item, config: fieldItem.config, target: fieldItem.extra.preloadedFiles });
        }
      }
      if (options.attachmentPipeline) {
        await prepareAttachmentPipeline(attachmentEntries, api_key, metrics, options.uploadBatchSize || 10, options.assertActive, options.onProgress);
      } else {
        const downloadStartedAt = metrics ? performance.now() : 0;
        const downloaded = await Promise.all(attachmentEntries.map(async entry => ({
          ...entry, files: await createAttachmentFiles(entry.config, entry.item, api_key),
        })));
        if (metrics) {
          metrics.downloadMs = performance.now() - downloadStartedAt;
          const files = downloaded.flatMap(entry => entry.files);
          metrics.attachmentCount = files.length;
          metrics.attachmentBytes = files.reduce((sum, file) => sum + file.size, 0);
          const expected = downloaded.reduce((sum, entry) => sum + getAttachmentUrls(entry.config, entry.item).length, 0);
          if (metrics.attachmentCount !== expected) throw new Error('测试图片下载不完整');
        }
        const uploadStartedAt = metrics ? performance.now() : 0;
        await uploadAttachmentFilesInBatch(downloaded, options.assertActive);
        if (metrics) metrics.uploadMs = performance.now() - uploadStartedAt;
      }

      let records = [];
      let normalizedRecords = [];
      const keepExistingValue = (config, value, item) =>
        options.writeMode === 'upsert' && (
          (config.preserveOnEmpty && (value == null || value === '')) ||
          (options.attachmentPipeline && config.type === FieldType.Attachment && !getAttachmentUrls(config, item).length)
        );
      if (options.parallelCellCreation) {
        const recordChunks = chunkRecords(list, options.cellCreationBatchSize || 50);
        for (const items of recordChunks) {
          const prepared = await Promise.all(items.map(async item => {
            const cells = await Promise.all(availableFieldList.map(async ({ field, config, fieldType, extra }) => {
              const valueKeys = config.valueKeys || [config.key];
              const sourceValue = valueKeys.reduce((value, key) => value ?? item?.[key], undefined);
              const value = await normalizeCellValue(activeTable, field, sourceValue, config, fieldType, extra, item, api_key);
              options.assertActive?.();
              const cell = await field.createCell(value);
              return { cell, fieldId: field.id, value: await cell.getValue(), keepExisting: keepExistingValue(config, sourceValue, item) };
            }));
            return {
              record: cells.map(entry => entry.cell),
              normalizedRecord: Object.fromEntries(cells.filter(entry => !entry.keepExisting).map(entry => [entry.fieldId, entry.value])),
            };
          }));
          records.push(...prepared.map(item => item.record));
          normalizedRecords.push(...prepared.map(item => item.normalizedRecord));
        }
      } else {
        for (const item of list) {
          let record = [];
          let normalizedRecord = {};
          for (const { field, config, fieldType, extra } of availableFieldList) {
            const valueKeys = config.valueKeys || [config.key];
            const sourceValue = valueKeys.reduce((value, key) => value ?? item?.[key], undefined);
            const value = await normalizeCellValue(activeTable, field, sourceValue, config, fieldType, extra, item, api_key);
            options.assertActive?.();
            const cell = await field.createCell(value);
            record.push(cell);
            options.assertActive?.();
            if (!keepExistingValue(config, sourceValue, item)) {
              normalizedRecord[field.id] = await cell.getValue();
            }
            options.assertActive?.();
          }
          records.push(record);
          normalizedRecords.push(normalizedRecord);
        }
      }
      let recordIds = [];
      let writePrepared = false;
      const writeBatch = async (write, saveCheckpoint = false) => {
        options.assertActive?.();
        if (!writePrepared || saveCheckpoint) {
          await options.onBeforeWrite?.();
          writePrepared = true;
        } else if (options.assertCanWrite) {
          // 等待前一次 SDK 写入期间，另一窗口可能已经完成任务。
          await options.assertCanWrite();
        }
        options.assertActive?.();
        const start = metrics ? performance.now() : 0;
        const result = await write();
        if (metrics) metrics.writeMs += performance.now() - start;
        return result;
      };
      if (options.writeMode === 'upsert' || (options.reconcile && !options.appendState)) {
        const keyFields = keyConfigs.map(config => availableFieldList.find(item => item.config.key === config.key)?.field);
        if (!keyFields.every(Boolean)) {
          throw new Error(`未找到“${keyConfigs[0]?.name || uniqueKey}”字段，无法执行更新或新增`);
        }

        const uniqueRecords = new Map();
        let skippedCount = 0;
        list.forEach((item, index) => {
          const key = getUniqueKey(item?.[uniqueKey], item?.[fallbackUniqueKey]);
          if (!key) {
            skippedCount += 1;
            return;
          }
          uniqueRecords.set(key, { record: records[index], fields: normalizedRecords[index] });
        });
        if (skippedCount > 0) {
          ElMessage({ message: `${skippedCount} 条数据缺少${keyConfigs[0]?.name || uniqueKey}，未写入`, type: 'warning', plain: true });
        }

        const indexCache = options.upsertIndex || upsertIndexCache;
        const fallbackFieldId = fallbackConfig && (explicitMappings.get(fallbackUniqueKey)?.target_field_id
          || resolveFieldMetaByConfig(fieldMetaByName, fallbackConfig)?.fieldMeta?.id);
        // Keep the same index across mixed batches once the fallback column exists.
        const indexFields = fallbackUniqueKey ? [keyFields[0].id, fallbackFieldId || ''] : keyFields.map(field => field.id);
        const cacheKey = `${options.upsertCacheKey || 'default'}:${activeTable.id}:${indexFields.join(':')}`;
        let existingByKey = options.reconcile ? null : indexCache.get(cacheKey);
        if (!existingByKey) {
          existingByKey = new Map();
          let pageToken;
          const seenTokens = new Set();
          do {
            options.assertActive?.();
            const response = await activeTable.getRecordsByPage({ pageSize: 200, pageToken });
            options.assertActive?.();
            (response.records || []).forEach(existing => {
              const key = getUniqueKey(existing.fields?.[keyFields[0].id], existing.fields?.[fallbackFieldId]);
              if (key) existingByKey.set(key, existing.recordId);
            });
            if (response.hasMore && (!response.pageToken || seenTokens.has(response.pageToken))) throw new Error('读取目标表时未返回有效分页游标，无法核对写入结果');
            if (response.hasMore) seenTokens.add(response.pageToken);
            pageToken = response.hasMore ? response.pageToken : undefined;
          } while (pageToken !== undefined);
          indexCache.set(cacheKey, existingByKey);
        }

        const pendingUpdates = [];
        const pendingCreates = [];
        uniqueRecords.forEach(({ record, fields }, key) => {
          const recordId = existingByKey.get(key);
          if (recordId) {
            if (options.writeMode === 'upsert') pendingUpdates.push({ recordId, fields });
          } else {
            pendingCreates.push({ key, record });
          }
        });

        for (const updates of chunkRecords(pendingUpdates)) {
          const updated = await writeBatch(() => activeTable.setRecords(updates));
          recordIds = recordIds.concat(updated);
        }
        for (const creates of chunkRecords(pendingCreates)) {
          const created = await writeBatch(() => activeTable.addRecords(creates.map(item => item.record)));
          recordIds = recordIds.concat(created);
          created.forEach((recordId, index) => existingByKey.set(creates[index].key, recordId));
        }
      } else if (options.appendState) {
        const state = options.appendState;
        const fieldIds = availableFieldList.map(({ field }) => field.id);
        options.assertActive?.();
        if (state.pendingCount && JSON.stringify(state.fieldIds) !== JSON.stringify(fieldIds)) {
          throw new Error('目标字段已变化，无法核对上次写入，请恢复原字段后继续');
        }
        if (state.pendingCount && !Array.isArray(state.knownRecordIds) && !(state.knownRecordIds instanceof Set)) {
          throw new Error('无法区分历史行和本批新增结果，已暂停自动恢复');
        }
        state.fieldIds = fieldIds;
        // 有稳定标识的任务保留本批已确认的记录 ID；推荐词沿用原内容核对。
        const rememberConfirmed = keyConfigs.length > 0;
        // 重传附件的 token 不稳定，有稳定标识时只用标识核对新增行。
        const matchFields = rememberConfirmed
          ? availableFieldList.filter(({ config }) => keyConfigs.some(key => key.key === config.key)) : availableFieldList;
        // 有稳定文本标识的任务按批使用 SDK 筛选，无稳定标识的推荐词沿用原核对方式。
        const scopedBaseline = keyConfigs.length > 0 && matchFields.length === keyConfigs.length
          && matchFields.every(({ fieldType }) => fieldType === FieldType.Text);
        if (!scopedBaseline && !state.knownRecordIds) {
          state.knownRecordIds = (await readTableRecords(activeTable, options.assertActive)).map(record => record.recordId);
        }
        const recordKey = fields => JSON.stringify(matchFields.map(({ field, fieldType }) => {
          const value = fields[field.id];
          if (fieldType === FieldType.Text) {
            return Array.isArray(value) ? value.map(part => part.text).join('') : String(value ?? '');
          }
          if (fieldType === FieldType.SingleSelect) return value?.text ?? value ?? '';
          if (fieldType === FieldType.Url && Array.isArray(value)) return value.map(part => ({ type: part.type, text: part.text ?? '', link: part.link ?? '' }));
          return value ?? null;
        }));
        const readMatches = async keys => {
          const expected = new Set(keys);
          if (!scopedBaseline) {
            return (await readTableRecords(activeTable, options.assertActive)).filter(record => expected.has(recordKey(record.fields)));
          }
          const conditions = new Map();
          for (const key of expected) {
            const values = JSON.parse(key);
            // 作者备用标识只在主 ID 为空时参与筛选，读回后仍按完整标识核对。
            const index = values.findIndex(value => typeof value === 'string' && value !== '');
            if (index < 0) throw new Error('本批写入标识为空，无法核对追加结果');
            const fieldId = matchFields[index].field.id;
            const value = values[index];
            conditions.set(JSON.stringify([fieldId, value]), { fieldId, operator: 'is', value });
          }
          const filter = { conjunction: 'or', conditions: [...conditions.values()] };
          const matches = await readTableRecords(activeTable, options.assertActive, filter);
          return matches.filter(record => expected.has(recordKey(record.fields)));
        };
        let offset = 0;
        for (const batch of chunkRecords(records)) {
          let pending = batch;
          const recoveredIds = [];
          const keys = normalizedRecords.slice(offset, offset + batch.length).map(recordKey);
          if (state.pendingCount) {
            if (state.pendingCount !== batch.length) throw new Error('待核对批次与原结果不一致');
            if (state.matchKeys && JSON.stringify(state.matchKeys) !== JSON.stringify(keys)) {
              throw new Error('待核对批次与原结果不一致');
            }
            const confirmed = rememberConfirmed ? state.confirmedRecordIds : undefined;
            const matches = matchWrittenAppendRows(keys, await readMatches(keys), state.knownRecordIds, recordKey, confirmed);
            options.assertActive?.();
            if (rememberConfirmed && matches.some(Boolean)) state.confirmedRecordIds = matches.map(id => id ?? null);
            pending = batch.filter((_, index) => {
              if (!matches[index]) return true;
              recoveredIds.push(matches[index]);
              return false;
            });
          } else if (scopedBaseline) {
            state.knownRecordIds = (await readMatches(keys)).map(record => record.recordId);
            state.matchKeys = keys;
          }
          options.assertActive?.();
          state.pendingCount = batch.length;
          const created = pending.length ? await writeBatch(() => activeTable.addRecords(pending), rememberConfirmed) : [];
          if (created.length !== pending.length) throw new Error('写入未完成，请检查目标表格后重试');
          options.assertActive?.();
          const completedIds = recoveredIds.concat(created);
          if (scopedBaseline) {
            delete state.knownRecordIds;
            delete state.matchKeys;
          } else {
            state.knownRecordIds = [...new Set([...state.knownRecordIds, ...completedIds])];
          }
          if (rememberConfirmed) delete state.confirmedRecordIds;
          state.pendingCount = 0;
          recordIds = recordIds.concat(completedIds);
          await options.onBatchWritten?.(batch.length);
          offset += batch.length;
        }
      } else {
        for (const batch of chunkRecords(records)) {
          const created = await writeBatch(() => activeTable.addRecords(batch));
          recordIds = recordIds.concat(created);
        }
      }

      options.assertActive?.();
      if (options.stopAfterCurrentBatch) {
        if (metrics) metrics.totalMs = performance.now() - startedAt;
        return { tableId: activeTable.id, recordIds, ...(metrics ? { metrics } : {}) };
      }

      if (total > page) {
        page += 1;
        getList(task_id, 'next', targetTableId, selectedFieldKeys);
        return;
      } else {
        resetParams();
      }
    } catch (error) {
      if (options.appendState || error?.stopPolling || error?.taskEnded) throw error;
      if (options.stopAfterCurrentBatch) {
        const writeError = new Error(`${error?.message || '写入失败'}；已暂停写入，已写入的数据会保留，请点击「恢复任务」继续。`, { cause: error });
        writeError.writePaused = true;
        writeError.stopPolling = true;
        throw writeError;
      }
      if (options.measurePerformance) throw error;
      console.error("🚀 ~ createAndWriteData ~ error:", error)
      try {
        const tableName = getTableName(list);
        const { tableId: newTableId } = await createSequentialTable(tableName);
        await setupTableFields(newTableId, selectedFieldKeys, fieldMapping);
        return await createAndWriteData(list, type, task_id, newTableId, selectedFieldKeys, options);
        ElMessage({ plain: true, message: '当前多维表格已达到单表存储上限！已为您自动生成新表格展示全部数据', type: 'success', duration: 3000 });
        return;
      } catch (retryError) {
        console.error("🚀 ~ 创建新表重试写入失败:", retryError)
        const errorMsg = retryError?.message ? `写入失败：${retryError.message}` : "写入失败，请稍后重试";
        ElMessage({ plain: true, message: errorMsg, type: 'error', duration: 5000 });
        if (options.stopAfterCurrentBatch) {
          throw retryError;
        }
        resetParams();
      }
    }
  };

  onUnmounted(() => {
    closeInterval();
  });

  return {
    loading,
    profileProgress,
    resetParams,
    pollTaskStatus,
    closeInterval,
    getList,
    createAndWriteData,
    validateTableFields: (tableId, selectedFieldKeys = [], options = {}) => validateTableFields(tableId, selectedFieldKeys, fieldMapping, options),
  };
};
