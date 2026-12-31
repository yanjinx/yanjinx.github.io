'use strict';

function escapeMarkdown(text) {
    return String(text || '未提及').replace(/\|/g, '｜').replace(/\n+/g, ' ').trim();
}

function buildDigestContent(options) {
    const { runTime, added, total, errors, stats } = options;
    const lines = [];
    lines.push('### 辽宁数据治理 / FDE 岗位巡检');
    lines.push('');
    lines.push('- 时间：' + runTime);
    lines.push('- 本次新增：**' + added.length + '** 条');
    lines.push('- 岗位库合计：**' + total + '** 条');
    if (stats) {
        lines.push('- 巡检范围：列表页 ' + (stats.watchLists || 0) + ' 条、订阅页 ' + (stats.watchUrls || 0) + ' 条、投放 ' + (stats.inbox || 0) + ' 条、搜索线索 ' + (stats.rssHits || 0) + ' 条');
        lines.push('- 链接校验通过：' + (stats.verified || 0) + ' 条，拦截无效链接：' + (stats.rejected || 0) + ' 条');
    }
    lines.push('');

    if (added.length > 0) {
        lines.push('#### 新增岗位');
        for (const job of added.slice(0, 20)) {
            lines.push('');
            lines.push('**' + escapeMarkdown(job.position) + '**');
            lines.push('- 公司：' + escapeMarkdown(job.company) + '（' + escapeMarkdown(job.company_size) + '）');
            lines.push('- 城市 / 方向：' + escapeMarkdown(job.city) + ' / ' + escapeMarkdown(job.category));
            lines.push('- 平台：' + escapeMarkdown(job.source_platform));
            lines.push('- 原文：' + (String(job.source_url || '').startsWith('http') ? '[查看详情](' + job.source_url + ')' : escapeMarkdown(job.source_url)));
        }
    } else {
        lines.push('本次未发现可核验的新岗位，岗位库内容保持不变。');
    }

    if (errors && errors.length > 0) {
        lines.push('');
        lines.push('#### 校验提示（前 5 条）');
        for (const err of errors.slice(0, 5)) {
            lines.push('- ' + escapeMarkdown(err));
        }
    }
    return lines.join('\n');
}

async function sendServerChan(sendKey, title, desp) {
    if (!sendKey) return { sent: false, reason: '未配置 SERVERCHAN_SENDKEY' };
    const endpoint = 'https://sctapi.ftqq.com/' + encodeURIComponent(sendKey) + '.send';
    const body = new URLSearchParams({ title: title.slice(0, 32), desp });
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15000);
            let response;
            try {
                response = await fetch(endpoint, {
                    method: 'POST',
                    body,
                    signal: controller.signal,
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                });
            } finally {
                clearTimeout(timer);
            }
            const payload = await response.json();
            if (response.ok && Number(payload.code) === 0) {
                return { sent: true, data: payload };
            }
            lastError = new Error('Server酱返回 code=' + payload.code + ' message=' + (payload.message || '未知'));
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('Server酱推送失败');
}

module.exports = { buildDigestContent, sendServerChan };
