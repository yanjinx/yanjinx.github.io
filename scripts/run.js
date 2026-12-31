'use strict';

const fs = require('fs');
const path = require('path');
const collect = require('./collect');
const notify = require('./notify');

const ROOT_DIR = path.resolve(__dirname, '..');
const DRY_RUN = process.argv.includes('--dry-run');

function nowBeijingIso() {
    const parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
    }).formatToParts(new Date());
    const map = {};
    for (const part of parts) map[part.type] = part.value;
    return map.year + '-' + map.month + '-' + map.day + ' ' + map.hour + ':' + map.minute + ':' + map.second;
}

function dedupeKey(row) {
    if (row.digest && String(row.digest).trim()) return 'digest:' + String(row.digest).trim().toLowerCase();
    const url = String(row.source_url || '').trim().toLowerCase().replace(/\/$/, '');
    return 'row:' + [url, row.position || '', row.company || ''].join('|').toLowerCase();
}

function writeJson(filePath, data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function pickNewCandidates(existing, candidates, maxNew) {
    const seen = new Set(existing.map(dedupeKey));
    const added = [];
    const duplicated = [];
    for (const item of candidates) {
        const key = dedupeKey(item);
        if (seen.has(key)) {
            duplicated.push(item);
            continue;
        }
        seen.add(key);
        added.push(item);
        if (added.length >= maxNew) break;
    }
    return { added, duplicated };
}

async function main() {
    const config = collect.readJson(path.join(ROOT_DIR, 'config.json'), {});
    const sources = collect.readJson(path.join(__dirname, 'sources.json'), { rss: { enabled: false } });
    const jobsPath = path.join(ROOT_DIR, 'data', 'jobs.json');
    const leadsPath = path.join(ROOT_DIR, sources.leadsFile || 'data/leads.json');
    const lastRunPath = path.join(ROOT_DIR, 'data', 'last-run.json');

    const existing = collect.readJson(jobsPath, []);
    if (!Array.isArray(existing)) {
        throw new Error('data/jobs.json 必须是岗位数组');
    }
    const maxId = existing.reduce((acc, row) => Math.max(acc, Number(row.id) || 0), 0);

    const result = await collect.collectCandidates({ rootDir: ROOT_DIR, config, sources });
    const { added, duplicated } = pickNewCandidates(existing, result.candidates, config.maxNewPerRun || 20);
    const collectedAt = new Date().toISOString();
    const nextRows = existing.slice();
    const finalAdded = added.map((item, index) => {
        const row = Object.assign({}, item, {
            id: maxId + index + 1,
            collected_at: collectedAt,
        });
        nextRows.push(row);
        return row;
    });

    const runTime = nowBeijingIso();
    const title = '辽宁岗位巡检 ' + runTime.slice(11, 16) + ' · 新增 ' + finalAdded.length + ' 条';
    const desp = notify.buildDigestContent({
        runTime,
        added: finalAdded,
        total: nextRows.length,
        errors: result.errors,
        stats: result.stats,
    });

    console.log(JSON.stringify({
        runTime,
        dryRun: DRY_RUN,
        totalBefore: existing.length,
        totalAfter: nextRows.length,
        added: finalAdded.length,
        duplicated: duplicated.length,
        leads: result.leads.length,
        stats: result.stats,
        errors: result.errors.slice(0, 10),
    }, null, 2));

    if (DRY_RUN) {
        console.log('\n--- 推送预览 ---\n' + title + '\n\n' + desp);
        return;
    }

    writeJson(jobsPath, nextRows);
    const existingLeads = collect.readJson(leadsPath, { items: [] });
    const leadUrls = new Set((Array.isArray(existingLeads.items) ? existingLeads.items : []).map((item) => item.leadUrl));
    const mergedLeads = Array.isArray(existingLeads.items) ? existingLeads.items.slice() : [];
    for (const lead of result.leads) {
        if (!leadUrls.has(lead.leadUrl)) {
            leadUrls.add(lead.leadUrl);
            mergedLeads.push(lead);
        }
    }
    writeJson(leadsPath, Object.assign({}, existingLeads, {
        _hint: existingLeads._hint || 'RSS 搜索命中的线索会暂存在这里。Google/Bing 新闻跳转链接不是岗位详情页，需人工确认真实详情页后，把结构化岗位填入 inbox.json。',
        items: mergedLeads.slice(-200),
    }));
    writeJson(lastRunPath, {
        runTime,
        totalJobs: nextRows.length,
        addedCount: finalAdded.length,
        addedIds: finalAdded.map((item) => item.id),
        stats: result.stats,
        errors: result.errors.slice(0, 20),
    });

    const sendKey = process.env.SERVERCHAN_SENDKEY || '';
    if (!sendKey) {
        console.warn('未配置 SERVERCHAN_SENDKEY，已跳过微信推送');
        return;
    }
    try {
        const pushResult = await notify.sendServerChan(sendKey, title, desp);
        console.log('Server酱推送：', pushResult.sent ? '成功' : pushResult.reason);
    } catch (error) {
        console.error('Server酱推送失败：', error.message || String(error));
        process.exitCode = 1;
    }
}

main().catch((error) => {
    console.error('运行失败：', error && error.stack ? error.stack : String(error));
    process.exitCode = 1;
});
