import test from 'node:test';
import assert from 'node:assert/strict';
import { FieldType, NumberFormatter, DateFormatter } from '@lark-base-open/js-sdk';
import { createDramaFields, createDramaCommentFields, getDramaCommentEntry, buildDramaSearchRequest, normalizeDramaItem, normalizeDramaEpisodes } from '../src/utils/dramaFields.mjs';
const sdk = { FieldType, NumberFormatter, DateFormatter };

test('短剧搜索保留平台原生字段、零与空值，不把热度当播放量', () => {
  const row = normalizeDramaItem('search', { type: 'series', series_id: '9234567890123456789', title: '剧名', play_count: 0, hot_score_text: '1291万热度', rating: null, actors: ['甲', '乙'] });
  assert.equal(row.series_id, '9234567890123456789');
  assert.equal(row.play_count, 0);
  assert.equal(row.rating, null);
  assert.equal(row.hot_score_text, '1291万热度');
  assert.equal(row.actors, '甲、乙');
  const fields = createDramaFields('search', sdk);
  assert.equal(fields.find(f => f.key === 'series_id').type, FieldType.Text);
  assert.equal(fields.find(f => f.key === 'series_url').type, FieldType.Url);
  assert.equal(fields.find(f => f.key === 'play_count').type, FieldType.Number);
  assert.equal(fields.find(f => f.key === 'hot_score_text').type, FieldType.Text);
});

test('剧集详情与分集分别按series_id和video_id输出，不补演员评分和下载链接', () => {
  const detail = { series_id: '123', title: '剧名', ctime: 1796000000, episodes: [{ video_id: '9234567890123456789', episode_number: 1, title: null }] };
  const rows = normalizeDramaEpisodes(detail);
  assert.equal(rows[0].series_id, '123');
  assert.equal(rows[0].video_id, '9234567890123456789');
  assert.equal(rows[0].episode_number, 1);
  assert.equal(rows[0].title, '');
  assert.equal(rows[0].series_title, '剧名');
  assert.equal(rows[0].ctime, 1796000000);
  assert.ok(!('play_url' in rows[0]));
  const detailKeys = createDramaFields('detail', sdk).map(f => f.key);
  assert.ok(!detailKeys.includes('actors'));
  assert.ok(!detailKeys.includes('rating'));
  assert.ok(createDramaFields('episodes', sdk).find(f => f.key === 'video_id').required);
  assert.throws(() => normalizeDramaEpisodes({ ...detail, episodes: [{ video_id: 123 }] }), /ID/);
});

test('两个评论入口固定scope、独立配置和恢复键，不暴露level', () => {
  const series = getDramaCommentEntry('series'), video = getDramaCommentEntry('video');
  assert.deepEqual(series.payload, { social_type: 'hongguo', hongguo_comment_scope: 'series' });
  assert.deepEqual(video.payload, { social_type: 'hongguo', hongguo_comment_scope: 'video' });
  for (const key of ['pluginType', 'fieldSelectionKey', 'taskStorageKey']) {
    assert.notEqual(series[key], video[key]);
    assert.notEqual(series[key], getDramaCommentEntry('')[key]);
  }
  assert.equal(createDramaCommentFields('series', sdk).find(f => f.key === 'note_id').name, '剧集ID');
  assert.equal(createDramaCommentFields('video', sdk).find(f => f.key === 'note_id').name, '单集ID');
  for (const scope of ['series', 'video']) {
    const fields = createDramaCommentFields(scope, sdk);
    assert.ok(!fields.some(field => ['note_url', 'ip_label'].includes(field.key)));
    assert.equal(fields.find(f => f.key === 'digg_count').getValue({}), null);
    assert.equal(fields.find(f => f.key === 'digg_count').getValue({ digg_count: 0 }), 0);
    assert.equal(fields.find(f => f.key === 't_create').getValue({ t_create: 0 }), 0);
  }
  assert.ok(createDramaCommentFields('series', sdk).some(f => f.key === 'rating'));
  assert.ok(!createDramaCommentFields('video', sdk).some(f => f.key === 'rating'));
  assert.throws(() => getDramaCommentEntry('other'), /范围/);
});

test('短剧搜索只提交关键词、页数和有效内容筛选，不发送社媒筛选', () => {
  assert.deepEqual(buildDramaSearchRequest({ keyword: ' 剧名 ', range: 'pages', pages: 2, contentTypes: ['comic'] }), { keyword: '剧名', pages: 2, filter_config: { content_types: ['comic'] } });
  assert.equal(buildDramaSearchRequest({ keyword: '剧名', range: 'all', contentTypes: [] }).pages, 0);
  assert.throws(() => buildDramaSearchRequest({ keyword: '', pages: 1 }), /关键词/);
  assert.throws(() => buildDramaSearchRequest({ keyword: '剧名', pages: 0 }), /页数/);
  assert.throws(() => buildDramaSearchRequest({ keyword: '剧名', pages: 1, contentTypes: ['image_text'] }), /内容类型/);
});


test('分集信息只保留集数和完整单集ID，省略标题且恢复归一化不丢失', () => {
  const field = createDramaFields('detail', sdk).find(field => field.key === 'episodes_info');
  assert.ok(field);
  assert.equal(field.name, '分集信息');
  assert.equal(field.type, FieldType.Text);
  assert.equal(field.defaultSelected, false);
  assert.ok(!createDramaFields('search', sdk).some(field => field.key === 'episodes_info'));
  const row = normalizeDramaItem('detail', { series_id: '123', episodes: [
    { video_id: '9234567890123456789', episode_number: 1, title: null },
    { video_id: '456', episode_number: 2, title: '重逢' },
  ] });
  assert.equal(row.episodes_info, '第1集｜单集ID：9234567890123456789\n第2集｜单集ID：456');
  assert.ok(!('episodes' in row));
  assert.equal(normalizeDramaItem('detail', structuredClone(row)).episodes_info, row.episodes_info);
  assert.equal(normalizeDramaItem('detail', { series_id: '123', episodes: [] }).episodes_info, '');
  assert.equal(normalizeDramaItem('detail', { series_id: '123' }).episodes_info, '');
  assert.throws(() => normalizeDramaItem('detail', { series_id: '123', episodes: [{ video_id: 123 }] }), /ID/);
});
