<script setup>
import { bitable } from "@lark-base-open/js-sdk";
import { ElMessage } from "element-plus";
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import ProfileFetch from './ProfileFetch.vue'
import KeywordSearch from './KeywordSearch.vue'
import ProductSearch from './ProductSearch.vue'
import DramaDataFetch from './DramaDataFetch.vue'
import BloggerSearch from './BloggerSearch.vue'
import CommentFetch from './CommentFetch.vue'
import ProductReviewFetch from './ProductReviewFetch.vue'
import VideoDataFetch from './VideoDataFetch.vue'
import VideoCopySummary from './VideoCopySummary.vue'
import BloggerInfoFetch from './BloggerInfoFetch.vue'
import SearchSuggestions from './SearchSuggestions.vue'
import XhsDownload from './XhsDownload.vue'
import UrlToAttachment from './UrlToAttachment.vue'
import SeriesFetch from './SeriesFetch.vue'
import HotListFetch from './HotListFetch.vue'
import { fetchPlatformConfigOptions } from '@/utils/platformConfig'

const api_key = ref("");
const api_key_disabled = ref(true);
const api_key_saving = ref(false);
const api_key_compact = computed(() => api_key_disabled.value && Boolean(api_key.value));
const currentPage = ref("home");
const currentCategory = ref("works");
let apiKeyInitializationActive = true;

const PLATFORM_CONFIG_NAMES = {
  search: 'feishu_social_type',
  hot: 'feishu_hot_type',
};
const API_KEY_CLEARED_MARKER = "__cleared__";
const TYPE_OPTIONS = [
  { value: "xhs", label: "小红书" },
  { value: "douyin", label: "抖音" },
  { value: "tiktok", label: "TikTok" },
  { value: "kuaishou", label: "快手" },
  { value: "weibo", label: "微博" },
  { value: "wechat", label: "视频号" },
  { value: "wechat_mp", label: "公众号" },
  { value: "bilibili", label: "哔哩哔哩" },
  { value: "zhihu", label: "知乎" },
  { value: "toutiao", label: "今日头条" },
  { value: "tieba", label: "百度贴吧" },
  { value: "haokan", label: "好看视频" },
  { value: "instagram", label: "Instagram" },
  { value: "facebook", label: "Facebook" },
  { value: "dewu", label: "得物" },
  { value: "youtube", label: "YouTube" },
  { value: "x", label: "X" },
]
const social_type_options = ref([...TYPE_OPTIONS]);

onBeforeUnmount(() => { apiKeyInitializationActive = false; });

onMounted(async () => {
  try {
    const key = await bitable.bridge.getData("api_key");
    if (!apiKeyInitializationActive) return;
    if (key && typeof key === "string" && key.trim() && key !== API_KEY_CLEARED_MARKER) {
      api_key.value = key;
      const options = await fetchPlatformConfig(PLATFORM_CONFIG_NAMES.search, TYPE_OPTIONS, () => apiKeyInitializationActive);
      if (apiKeyInitializationActive) social_type_options.value = options;
    }
  } catch (error) {
    if (apiKeyInitializationActive) throw error;
  }
});

const openPage = (page) => {
  if (api_key_saving.value) return;
  currentPage.value = page;
};

const editApiKey = () => {
  apiKeyInitializationActive = false;
  api_key_disabled.value = false;
};

const saveApiKey = async () => {
  if (api_key_saving.value) return;
  apiKeyInitializationActive = false;
  api_key_saving.value = true;
  const key = api_key.value.trim();
  api_key.value = key;
  try {
    if (key === "") {
      await bitable.bridge.setData("api_key", API_KEY_CLEARED_MARKER);
      api_key_disabled.value = true;
      social_type_options.value = [...TYPE_OPTIONS];
      return;
    }
    await bitable.bridge.setData("api_key", key);
    social_type_options.value = await fetchPlatformConfig(PLATFORM_CONFIG_NAMES.search, TYPE_OPTIONS);
    api_key_disabled.value = true;
    ElMessage({ message: "保存成功", type: "success", plain: true, duration: 3000 });
  } catch (error) {
    ElMessage({ message: error?.message || "保存 API Key 失败，请重试", type: "error", plain: true, duration: 5000 });
  } finally {
    api_key_saving.value = false;
  }
};

const fetchPlatformConfig = async (name, fallbackOptions = [], isCurrent = () => true) => {
  try {
    return await fetchPlatformConfigOptions(api_key.value, name, fallbackOptions);
  } catch (error) {
    if (!isCurrent()) return [...fallbackOptions];
    console.error('获取平台配置失败:', error);
    ElMessage({ message: "获取平台配置失败，使用默认设置", type: "warning", plain: true, duration: 5000 });
    return [...fallbackOptions];
  }
};
</script>

<template>
  <!-- 一级页面：功能入口 -->
  <div v-if="currentPage === 'home'" class="home-page">
    <div class="banner-top"></div>
    <!-- Banner -->
    <div class="banner-section">
      <div class="banner-deco-dot"></div>
      <div class="banner-deco-ring"></div>
      <div class="banner-heading">
        <div class="banner-title">加入交流群</div>
        <a
          class="banner-help"
          href="https://congxin.feishu.cn/docx/IKK4drqhdo5WkqxbJMCcHpeWnHe?from=from_copylink"
          target="_blank"
        >
          <svg class="help-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="10"></circle>
            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
            <line x1="12" y1="17" x2="12.01" y2="17"></line>
          </svg>
          <span class="help-text">帮助文档</span>
        </a>
      </div>
      <div class="banner-bottom">
        <div class="banner-subtitle">使用答疑 · 更新通知</div>
        <a class="banner-btn" href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=688icbad-0387-420e-a6e6-1ba184ac6e9a" target="_blank">
          <span>立即进群</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="10"></circle>
            <polyline points="12 16 16 12 12 8"></polyline>
            <line x1="8" y1="12" x2="16" y2="12"></line>
          </svg>
        </a>
      </div>
    </div>

    <!-- API Key 配置区 -->
    <div class="api-section" :class="{ 'api-section--compact': api_key_compact }">
      <div class="api-header">
        <div class="api-title-group">
          <span class="api-title">{{ api_key_compact ? 'API Key' : 'API Key 设置' }}</span>
          <span v-if="api_key_compact" class="api-status">已配置</span>
          <a v-else class="api-link" href="https://socialdatax.com?from=feishu:plugin" target="_blank">点击获取API密钥</a>
        </div>
        <button v-if="api_key_disabled" type="button" class="api-edit" :disabled="api_key_saving" @click="editApiKey">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
          {{ api_key ? '修改' : '配置' }}
        </button>
      </div>
      <div v-if="!api_key_compact" class="api-input-wrap">
        <el-input type="password" v-model="api_key" class="arco-input" placeholder="" :disabled="api_key_disabled || api_key_saving"
          show-password />
      </div>
      <button v-if="!api_key_disabled" type="button" class="api-save-btn" :disabled="api_key_saving" @click="saveApiKey">
        {{ api_key_saving ? '保存中…' : '保存' }}
      </button>
    </div>

    <!-- 功能分组卡片区 -->
    <div class="cards-section">
      <div class="category-tabs" role="group" aria-label="数据分类">
        <button
          type="button"
          class="category-tab"
          :class="{ active: currentCategory === 'works' }"
          :aria-pressed="currentCategory === 'works'"
          @click="currentCategory = 'works'"
        >社媒数据</button>
        <button
          type="button"
          class="category-tab"
          :class="{ active: currentCategory === 'products' }"
          :aria-pressed="currentCategory === 'products'"
          @click="currentCategory = 'products'"
        >电商数据</button>
        <button type="button" class="category-tab" :class="{ active: currentCategory === 'drama' }"
          :aria-pressed="currentCategory === 'drama'" @click="currentCategory = 'drama'">短剧数据</button>
      </div>
      <div v-if="currentCategory === 'works'" class="cards-grid">
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('video')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
              <line x1="8" y1="21" x2="16" y2="21"></line>
              <line x1="12" y1="17" x2="12" y2="21"></line>
              <polyline points="9 10 12 7 15 10"></polyline>
            </svg>
          </div>
          <span class="func-name">作品详情</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('blogger')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
              <path d="M16 11l2 2 4-4"></path>
            </svg>
          </div>
          <span class="func-name">作者信息</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('profile')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <rect x="3" y="3" width="7" height="7" rx="1"></rect>
              <rect x="14" y="3" width="7" height="7" rx="1"></rect>
              <rect x="14" y="14" width="7" height="7" rx="1"></rect>
              <rect x="3" y="14" width="7" height="7" rx="1"></rect>
            </svg>
          </div>
          <span class="func-name">作者作品</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('search')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
          </div>
          <span class="func-name">作品搜索</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('series')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <rect x="2" y="2" width="20" height="20" rx="2" ry="2"></rect>
              <line x1="2" y1="8" x2="22" y2="8"></line>
              <line x1="2" y1="16" x2="22" y2="16"></line>
              <line x1="8" y1="8" x2="8" y2="22"></line>
              <line x1="16" y1="8" x2="16" y2="22"></line>
            </svg>
          </div>
          <span class="func-name">短剧获取</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('comment')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
            </svg>
          </div>
          <span class="func-name">作品评论</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('hot')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <line x1="12" y1="20" x2="12" y2="10"></line>
              <line x1="18" y1="20" x2="18" y2="4"></line>
              <line x1="6" y1="20" x2="6" y2="16"></line>
            </svg>
          </div>
          <span class="func-name">热榜</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('videoCopySummary')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path>
              <polyline points="14 3 14 9 20 9"></polyline>
              <line x1="8" y1="13" x2="16" y2="13"></line>
              <line x1="8" y1="17" x2="13" y2="17"></line>
            </svg>
          </div>
          <span class="func-name">视频文案</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('xhsDownload')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M4 16v1a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"></path>
            </svg>
          </div>
          <span class="func-name">小红书下载</span>
        </button>
        <!-- 链接转附件 -->
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('urlToAttachment')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
            </svg>
          </div>
          <span class="func-name">链接转附件</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('bloggerSearch')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <circle cx="10" cy="8" r="4"></circle><path d="M3 21a7 7 0 0 1 14 0"></path><circle cx="18" cy="17" r="3"></circle><path d="m20.2 19.2 2 2"></path>
            </svg>
          </div>
          <span class="func-name">作者搜索</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('searchSuggestions')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <circle cx="10.5" cy="10.5" r="6.5"></circle>
              <line x1="15.5" y1="15.5" x2="21" y2="21"></line>
              <path d="M10.5 7.5v6M7.5 10.5h6"></path>
            </svg>
          </div>
          <span class="func-name">搜索推荐词</span>
        </button>
      </div>
      <div v-else-if="currentCategory === 'products'" class="cards-grid">
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('productSearch')">
          <div class="func-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 6 6M7 10h6M10 7v6" /></svg></div>
          <span class="func-name">商品搜索</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('productDetail')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
              <path d="m12 3 9 5v8l-9 5-9-5V8l9-5z"></path>
              <path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5"></path>
            </svg>
          </div>
          <span class="func-name">商品详情</span>
        </button>
        <button type="button" class="arco-card" :disabled="api_key_saving" @click="openPage('productReview')">
          <div class="func-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
              <path d="m9 10 2 2 4-4"></path>
            </svg>
          </div>
          <span class="func-name">商品评价</span>
        </button>
      </div>
      <div v-else class="cards-grid">
        <button v-for="entry in [
          { page: 'dramaSearch', title: '短剧搜索' },
          { page: 'dramaDetail', title: '剧集详情' },
          { page: 'dramaSeriesComments', title: '整剧剧评' },
          { page: 'dramaVideoComments', title: '单集评论' },
        ]" :key="entry.page" type="button" class="arco-card" :disabled="api_key_saving" @click="openPage(entry.page)">
          <div class="func-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m10 8 6 4-6 4z" /></svg></div>
          <span class="func-name">{{ entry.title }}</span>
        </button>
      </div>
    </div>
  </div>

  <!-- 二级页面：作者作品 -->
  <ProfileFetch v-if="currentPage === 'profile'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：短剧获取 -->
  <SeriesFetch v-if="currentPage === 'series'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：热榜 -->
  <HotListFetch
    v-if="currentPage === 'hot'"
    :api_key="api_key"
    :config_name="PLATFORM_CONFIG_NAMES.hot"
    @back="currentPage = 'home'"
  />

  <!-- 二级页面：作品搜索 -->
  <KeywordSearch v-if="currentPage === 'search'" :api_key="api_key" :social_type_options="social_type_options" @back="currentPage = 'home'" />

  <!-- 二级页面：作者搜索 -->
  <BloggerSearch v-if="currentPage === 'bloggerSearch'" :api_key="api_key" :social_type_options="social_type_options" @back="currentPage = 'home'" />

  <!-- 二级页面：搜索推荐词 -->
  <SearchSuggestions v-if="currentPage === 'searchSuggestions'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：作品评论 -->
  <CommentFetch v-if="currentPage === 'comment'" :api_key="api_key" @back="currentPage = 'home'" />

  <DramaDataFetch v-if="currentPage === 'dramaSearch'" mode="search" :api_key="api_key" @back="currentPage = 'home'" />
  <DramaDataFetch v-if="currentPage === 'dramaDetail'" mode="detail" :api_key="api_key" @back="currentPage = 'home'" />
  <CommentFetch v-if="currentPage === 'dramaSeriesComments'" key="drama-series" drama-scope="series" :api_key="api_key" @back="currentPage = 'home'" />
  <CommentFetch v-if="currentPage === 'dramaVideoComments'" key="drama-video" drama-scope="video" :api_key="api_key" @back="currentPage = 'home'" />

  <ProductSearch v-if="currentPage === 'productSearch'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：商品评价 -->
  <ProductReviewFetch v-if="currentPage === 'productReview'" :api_key="api_key" @back="currentPage = 'home'" />

  <VideoDataFetch v-if="currentPage === 'productDetail'" product-detail :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：作品详情 -->
  <VideoDataFetch v-if="currentPage === 'video'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：作者信息 -->
  <BloggerInfoFetch v-if="currentPage === 'blogger'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：视频文案 -->
  <VideoCopySummary v-if="currentPage === 'videoCopySummary'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：小红书下载 -->
  <XhsDownload v-if="currentPage === 'xhsDownload'" :api_key="api_key" @back="currentPage = 'home'" />

  <!-- 二级页面：链接转附件 -->
  <UrlToAttachment v-if="currentPage === 'urlToAttachment'" :api_key="api_key" @back="currentPage = 'home'" />


</template>

<style scoped>
.home-page {
  font-family: var(--app-font-family);
  min-height: 100vh;
  background: #FFFFFF;
}

/* Banner */
.banner-top {
  padding: 10px
}
.banner-section {
  margin: 0 20px;
  padding: var(--app-space-group);
  background: linear-gradient(135deg, #FFF0F2 0%, #FFE6E9 100%);
  border-radius: 8px;
  position: relative;
  overflow: hidden;
}
.banner-section::before {
  content: '';
  position: absolute;
  top: -24px;
  right: -24px;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background: #FFB3BB;
  opacity: 0.15;
  filter: blur(24px);
  z-index: 0;
  pointer-events: none;
}
.banner-section::after {
  content: '';
  position: absolute;
  bottom: 12px;
  right: 12px;
  width: 64px;
  height: 64px;
  border-radius: 12px;
  border: 2px solid #FFF0F2;
  opacity: 0.12;
  z-index: 0;
  pointer-events: none;
}
.banner-deco-dot {
  position: absolute;
  bottom: 28px;
  right: 28px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #FFB3BB;
  opacity: 0.18;
  z-index: 0;
  pointer-events: none;
}
.banner-deco-ring {
  position: absolute;
  top: 16px;
  right: 56px;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1.5px solid #FFF0F2;
  opacity: 0.14;
  z-index: 0;
  pointer-events: none;
}
.banner-heading,
.banner-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--app-space-control);
}
.banner-bottom {
  margin-top: var(--app-space-control);
}
.banner-title {
  font-size: var(--app-font-size-hero);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
  line-height: 28px;
  margin-bottom: 0;
  position: relative;
  z-index: 1;
}
.banner-subtitle {
  font-size: var(--app-font-size-small);
  font-weight: var(--app-font-weight-regular);
  line-height: 22px;
  margin-bottom: 0;
  position: relative;
  z-index: 1;
  color: #4E5969;
}
.banner-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  height: 32px;
  flex-shrink: 0;
  font-size: var(--app-font-size-small);
  font-weight: var(--app-font-weight-medium);
  color: #FFFFFF;
  background: #A8071A;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s ease;
  font-family: inherit;
  text-decoration: none;
  position: relative;
  z-index: 1;
}
.banner-btn:hover { background: #C11126; }
.banner-btn:active { background: #8A0515; }
.banner-btn svg {
  width: 14px;
  height: 14px;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: #FFFFFF;
}
.banner-help {
  position: relative;
  flex-shrink: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s ease;
  text-decoration: none;
}
.banner-help:hover {
  background: rgba(168, 7, 26, 0.06);
}
.banner-help:hover .help-icon {
  stroke: #A8071A;
}
.banner-help:hover .help-text {
  color: #A8071A;
}
.banner-help .help-icon {
  width: 14px;
  height: 14px;
  stroke: #86909C;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: stroke 0.2s ease;
  flex-shrink: 0;
}
.banner-help .help-text {
  font-size: var(--app-font-size-caption);
  font-weight: var(--app-font-weight-regular);
  color: #86909C;
  line-height: 20px;
  transition: color 0.2s ease;
}

/* API Key 区 */
.api-section {
  margin: var(--app-space-group) 20px 0;
  padding: 16px;
  background: #FFFFFF;
  border: 1px solid rgba(0, 0, 0, 0.06);
  border-radius: 8px;
  box-sizing: border-box;
}
.api-section--compact {
  padding: 12px 16px;
}
.api-section--compact .api-header {
  margin-bottom: 0;
}
.api-section--compact .api-title {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  line-height: 22px;
}
.api-status {
  font-size: var(--app-font-size-small);
  color: #86909C;
  line-height: 22px;
}
.api-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.api-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.api-title {
  font-size: var(--app-font-size-section);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
  line-height: 24px;
}
.api-link {
  font-size: var(--app-font-size-small);
  color: #A8071A;
  text-decoration: none;
  cursor: pointer;
  transition: all 0.2s;
  line-height: 20px;
  padding: 2px 6px;
  border-radius: 4px;
}
.api-link:hover {
  background: #FFF0F2;
  opacity: 0.85;
}
.api-edit {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: var(--app-font-size-small);
  line-height: 22px;
  gap: 6px;
  cursor: pointer;
  color: #A8071A;
  transition: color 0.2s;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.api-edit:hover { color: #A8071A; }
.api-edit svg {
  width: 14px;
  height: 14px;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.api-input-wrap {
  position: relative;
}
.api-save-btn {
  border: 0;
  padding: 0;
  font-family: inherit;
  margin-top: 12px;
  background: #A8071A;
  width: 100%;
  height: 32px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  cursor: pointer;
  transition: background 0.2s ease;
}
.api-save-btn:hover { background: #C11126; }
.api-save-btn:active { background: #8A0515; }
.api-save-btn:disabled {
  background: #FAFAFA;
  color: #86909C;
  cursor: not-allowed;
}
.api-edit:disabled {
  color: #86909C;
  cursor: not-allowed;
}

/* 功能分组卡片区 */
.cards-section {
  padding: var(--app-space-section) 20px;
  box-sizing: border-box;
}
.category-tabs {
  display: flex;
  width: 100%;
  gap: 0;
  margin-bottom: var(--app-space-group);
}
.category-tab {
  flex: 1 1 50%;
  padding: 0 0 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  font-family: var(--app-font-family);
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-regular);
  color: #86909C;
  letter-spacing: 0.3px;
  line-height: 22px;
  text-align: center;
  cursor: pointer;
}
.category-tab:hover {
  color: #A8071A;
}
.category-tab.active {
  color: #A8071A;
  border-bottom-color: currentColor;
  font-weight: var(--app-font-weight-medium);
}
.category-tab:focus-visible {
  outline: 2px solid #8A0515;
  outline-offset: 2px;
  border-radius: 2px;
}
.cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--app-space-group);
}

/* 卡片 */
.arco-card {
  font-family: var(--app-font-family);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 88px;
  min-width: 0;
  padding: 16px 8px;
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 100ms, border-color 100ms, box-shadow 100ms;
}
.arco-card .func-icon {
  width: 24px;
  height: 24px;
  margin-bottom: var(--app-space-control);
  color: #A8071A;
  display: flex;
  align-items: center;
  justify-content: center;
}
.arco-card .func-icon svg {
  width: 100%;
  height: 100%;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.arco-card .func-name {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  color: #1D2129;
  text-align: center;
  line-height: 22px;
}
.arco-card:hover {
  background: #FFF0F2;
  border-color: #A8071A;
  box-shadow: 0 2px 8px rgba(168, 7, 26, 0.1);
}
.arco-card:hover .func-icon { color: #A8071A; }
.arco-card:hover .func-name { color: #1D2129; }
.arco-card:active {
  background: #FFB3BB;
  border-color: #8A0515;
  box-shadow: none;
}
.arco-card:active .func-icon { color: #8A0515; }
.arco-card:active .func-name { color: #8A0515; }
.arco-card:disabled {
  background: #FAFAFA;
  border-color: #E5E6EB;
  box-shadow: none;
  cursor: not-allowed;
}
.arco-card:disabled .func-icon,
.arco-card:disabled .func-name {
  color: #86909C;
}
@media (max-width: 359px) {
  .banner-section { padding: 12px; }
  .banner-subtitle { font-size: var(--app-font-size-caption); }
  .banner-btn { padding: 0 8px; font-size: var(--app-font-size-caption); }
}
@media (prefers-reduced-motion: reduce) {
  .arco-card { transition: none; }
}
</style>
