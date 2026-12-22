import fs from 'node:fs';
import axios from 'axios';
import { ref } from 'vue';

// 执行真实请求层和 Axios 拦截器，只替换构建环境和外部 HTTP 适配器。
export function loadRequestModule(env = { VITE_API_BASE_URL: '' }) {
  const source = fs.readFileSync(new URL('../../src/utils/request.js', import.meta.url), 'utf8')
    .replace(/^import .*\n/gm, '')
    .replace('const env = import.meta.env;', `const env = ${JSON.stringify(env)};`)
    .replaceAll('export const ', 'const ')
    .replace('export default service', 'return { service, API_BASE_URL, FEISHU_API_BASE_URL, FEISHU_API_PATH_PREFIX, LEGACY_FEISHU_API_PATH_PREFIX, buildApiUrl, buildFeishuApiUrl, buildFeishuApiPath, feishuRequest };');
  return new Function('axios', 'PLUGIN_VERSION', source)(axios, 'test-version');
}

export function loadRequestService() {
  return loadRequestModule().service;
}

export function rejectHttp(config, status, message = '测试 API Key 已失效') {
  return Promise.reject(new axios.AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config,
    undefined, { status, data: { msg: message }, config }));
}

// 复用真实任务管理逻辑，将飞书、请求和提示接到各测试自己的宿主。
export function loadScheduleTaskListModule({ bitable, buildFeishuApiPath, feishuRequest, ElMessage, confirm }) {
  const source = fs.readFileSync(new URL('../../src/composables/useScheduleTaskList.js', import.meta.url), 'utf8')
    .replace(/^import .*\n/gm, '').replace('export function', 'function');
  return new Function('ref', 'bitable', 'buildFeishuApiPath', 'feishuRequest', 'ElMessage', 'confirm', source + '\nreturn useScheduleTaskList;')(
    ref, bitable, buildFeishuApiPath, feishuRequest, ElMessage, confirm,
  );
}
