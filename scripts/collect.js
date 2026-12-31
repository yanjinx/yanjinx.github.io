'use strict';

const fs = require('fs');
const path = require('path');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function readJson(filePath, fallback) {
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
        return fallback;
    }
}

function stripTags(text) {
    return String(text || '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

async function fetchText(url, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 12000);
    try {
        const response = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: {
                'User-Agent': USER_AGENT,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9',
            },
        });
        const text = await response.text();
        return {
            ok: response.ok,
            status: response.status,
            finalUrl: response.url || url,
            text,
        };
    } finally {
        clearTimeout(timer);
    }
}

function parseRssItems(xml) {
    const items = [];
    const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
    for (const block of blocks) {
        const pick = (tag) => {
            const match = block.match(new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
            return match ? stripTags(match[1]) : '';
        };
        const linkMatch = block.match(/<link\b[^>]*href="([^"]+)"[^>]*>/i)
            || block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
        const link = linkMatch ? stripTags(linkMatch[1]) : '';
        const title = pick('title');
        if (!title || !link) continue;
        items.push({
            title,
            url: link,
            published: pick('pubDate') || pick('published') || pick('updated'),
            summary: pick('description') || pick('summary'),
            source: pick('source'),
        });
    }
    return items;
}

function extractMainText(html, config) {
    let text = String(html || '')
        .replace(/<(header|nav|footer|aside|script|style)\b[\s\S]*?<\/\1>/gi, ' ');
    const markers = (config && config.footerMarkers) || [];
    for (const marker of markers) {
        const index = text.indexOf(marker);
        if (index > 0) text = text.slice(0, index);
    }
    return stripTags(text);
}

function hasAny(text, keywords) {
    const value = String(text || '');
    return (keywords || []).some((word) => value.toLowerCase().indexOf(String(word).toLowerCase()) !== -1);
}

function matchesScope(text, config) {
    return hasAny(text, config.regionKeywords) && hasAny(text, config.roleKeywords);
}

function isDirectDetailUrl(url, config) {
    if (!/^https:\/\//i.test(url || '')) return false;
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    if ((config.excludedUrlHosts || []).some((item) => host === item.toLowerCase() || host.endsWith('.' + item.toLowerCase()))) {
        return false;
    }
    const full = parsed.href.toLowerCase();
    if ((config.excludedUrlPatterns || []).some((pattern) => full.indexOf(pattern.toLowerCase()) !== -1)) {
        return false;
    }
    return true;
}

async function verifyDetailUrl(url, config, timeoutMs) {
    const candidate = String(url || '').trim();
    if (!isDirectDetailUrl(candidate, config)) {
        return { valid: false, reason: '非岗位详情页直链' };
    }
    try {
        const result = await fetchText(candidate, timeoutMs);
        if (!result.ok) {
            return { valid: false, reason: 'HTTP ' + result.status };
        }
        const plain = stripTags(result.text);
        const hit = (config.brokenPagePatterns || []).find((pattern) => plain.indexOf(pattern) !== -1);
        if (hit) {
            return { valid: false, reason: '页面提示「' + hit + '」' };
        }
        if (plain.length < 120) {
            return { valid: false, reason: '页面内容过少' };
        }
        return { valid: true, finalUrl: result.finalUrl, text: plain };
    } catch (error) {
        return { valid: false, reason: '请求失败：' + (error && error.message ? error.message : String(error)) };
    }
}

function makeDigest(row) {
    if (row.digest && String(row.digest).trim()) return String(row.digest).trim();
    const seed = [row.source_url || '', row.position || '', row.company || ''].join('|');
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return 'auto-' + (hash >>> 0).toString(16);
}

function inferCategory(text) {
    return /FDE|前沿部署|前线部署|前端部署|Forward Deployed|AI交付/i.test(text || '') ? 'FDE' : '数据治理';
}

function inferPlatform(url) {
    const host = (() => {
        try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
    })();
    if (host.indexOf('zhipin.com') !== -1) return 'BOSS直聘';
    if (host.indexOf('zhaopin.com') !== -1) return '智联招聘';
    if (host.indexOf('liepin.com') !== -1) return '猎聘';
    if (host.indexOf('51job.com') !== -1) return '前程无忧';
    if (host.indexOf('yupao.com') !== -1) return '鱼泡直聘';
    if (host.indexOf('mp.weixin.qq.com') !== -1) return '微信公众号文章';
    if (host.indexOf('gaoxiaojob.com') !== -1) return '高校人才网';
    if (host.indexOf('zhaodagong.com') !== -1) return '招大工';
    return host || '招聘平台';
}

function extractFromPage(text, fallbackTitle, fallbackUrl) {
    const plain = stripTags(text);
    const title = fallbackTitle && fallbackTitle.trim() ? fallbackTitle.trim() : (plain.slice(0, 60) || '岗位详情');
    const titleCompany = title.match(/([\u4e00-\u9fa5A-Za-z0-9()（）]{2,40}(?:股份有限公司|有限责任公司|有限公司|集团|研究院|设计院|信息中心|管理局))/);
    const companyMatch = plain.match(/(?:公司名称|招聘单位|用人单位|企业名称)[：:\s]*([^\s，,。；;]{2,40})/);
    const sizeMatch = plain.match(/(\d+\s*-\s*\d+\s*人|\d+\s*人以上|\d{1,5}\s*人)/);
    const headcountMatch = plain.match(/(?:招聘人数|招录人数|招聘人数)[：:\s]*(\d+\s*人?)/);
    const publishMatch = plain.match(/(20\d\d[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/);
    const snippet = plain.slice(0, 600);
    return {
        position: title.slice(0, 80),
        company: titleCompany ? titleCompany[1] : (companyMatch ? companyMatch[1] : '未提及'),
        company_size: sizeMatch ? sizeMatch[1] : '未提及',
        publish_time: publishMatch ? publishMatch[1] : '未提及（平台在招）',
        recruit_time: '长期招聘中（平台未写截止日期）',
        headcount: headcountMatch ? headcountMatch[1] : '未提及',
        content: snippet || '详见招聘原文',
        article_title: title.slice(0, 120),
        account_name: inferPlatform(fallbackUrl),
        source_platform: inferPlatform(fallbackUrl),
        source_url: fallbackUrl,
        city: (configRegionHint(plain) || '辽宁'),
        category: inferCategory(title + ' ' + snippet),
    };
}

function configRegionHint(text) {
    const regions = ['沈阳', '大连', '鞍山', '抚顺', '本溪', '丹东', '锦州', '营口', '阜新', '辽阳', '盘锦', '铁岭', '朝阳', '葫芦岛', '辽宁'];
    return regions.find((item) => String(text || '').indexOf(item) !== -1) || '';
}

function normalizeInboxItem(item, config) {
    if (!item || typeof item !== 'object') return null;
    const url = String(item.source_url || '').trim();
    const position = String(item.position || item.article_title || '').trim();
    const company = String(item.company || '').trim();
    if (!position || !url) return null;
    const merged = Object.assign({
        company: '未提及',
        company_size: '未提及',
        publish_time: '未提及（平台在招）',
        recruit_time: '长期招聘中（平台未写截止日期）',
        headcount: '未提及',
        content: '详见招聘原文',
        article_title: position,
        account_name: inferPlatform(url),
        source_platform: inferPlatform(url),
        city: '辽宁',
        category: inferCategory(position + ' ' + (item.content || '')),
    }, item, {
        position,
        company,
        source_url: url,
    });
    merged.digest = makeDigest(merged);
    merged.category = inferCategory(position + ' ' + (merged.content || ''));
    return merged;
}

async function collectCandidates(options) {
    const rootDir = options.rootDir;
    const config = options.config;
    const sources = options.sources;
    const timeoutMs = config.requestTimeoutMs || 12000;
    const candidates = [];
    const leads = [];
    const errors = [];
    const stats = { inbox: 0, watchUrls: 0, rssHits: 0, verified: 0, rejected: 0 };

    // 1) 结构化候选（人工或 AI 会话投放），质量最高
    const inboxPath = path.join(rootDir, sources.inboxFile || 'data/inbox.json');
    const inbox = readJson(inboxPath, { items: [] });
    for (const raw of Array.isArray(inbox.items) ? inbox.items : []) {
        const item = normalizeInboxItem(raw, config);
        if (!item) {
            errors.push('inbox 条目缺少 position 或 source_url');
            continue;
        }
        stats.inbox += 1;
        const check = await verifyDetailUrl(item.source_url, config, timeoutMs);
        if (!check.valid) {
            stats.rejected += 1;
            errors.push('inbox 链接校验未通过：' + item.position + '（' + check.reason + '）');
            continue;
        }
        item.source_url = check.finalUrl;
        candidates.push(item);
        stats.verified += 1;
    }

    // 2) 用户订阅的具体文章/公告 URL
    for (const watchUrl of Array.isArray(sources.watchUrls) ? sources.watchUrls : []) {
        stats.watchUrls += 1;
        const check = await verifyDetailUrl(watchUrl, config, timeoutMs);
        if (!check.valid) {
            stats.rejected += 1;
            errors.push('订阅链接校验未通过：' + watchUrl + '（' + check.reason + '）');
            continue;
        }
        const mainText = extractMainText(check.text, config);
        if (!matchesScope(mainText.slice(0, 5000), config)) {
            errors.push('订阅链接未命中辽宁/数据治理或FDE关键词：' + watchUrl);
            continue;
        }
        const extracted = extractFromPage(mainText, '', check.finalUrl);
        extracted.digest = makeDigest(extracted);
        candidates.push(extracted);
        stats.verified += 1;
    }

    // 3) 官方/平台列表页：抽取招聘公告直链，逐条校验详情页后提取
    for (const listUrl of Array.isArray(sources.watchLists) ? sources.watchLists : []) {
        try {
            const listResponse = await fetchText(listUrl, timeoutMs);
            if (!listResponse.ok) {
                errors.push('列表页访问失败：' + listUrl + '（HTTP ' + listResponse.status + '）');
                continue;
            }
            const anchors = Array.from(listResponse.text.matchAll(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi));
            const seenInList = new Set();
            for (const match of anchors) {
                let href;
                try {
                    href = new URL(match[1], listResponse.finalUrl || listUrl).href;
                } catch {
                    continue;
                }
                const title = stripTags(match[2]);
                if (title.length < 6 || seenInList.has(href)) continue;
                seenInList.add(href);
                if (!/招聘|选聘|招录|招工/.test(title)) continue;
                if (!hasAny(title + ' ' + listUrl, config.regionKeywords)) continue;
                if (!isDirectDetailUrl(href, config)) continue;
                stats.watchLists = (stats.watchLists || 0) + 1;
                const check = await verifyDetailUrl(href, config, timeoutMs);
                if (!check.valid) {
                    stats.rejected += 1;
                    errors.push('详情页校验未通过：' + title + '（' + check.reason + '）');
                    continue;
                }
                const mainText = extractMainText(check.text, config);
                if (!matchesScope(mainText.slice(0, 6000), config)) continue;
                const extracted = extractFromPage(mainText, title, check.finalUrl);
                extracted.digest = makeDigest(extracted);
                candidates.push(extracted);
                stats.verified += 1;
            }
        } catch (error) {
            errors.push('列表页异常：' + listUrl + '（' + (error && error.message ? error.message : String(error)) + '）');
        }
    }

    // 4) 公开 RSS 搜索线索（仅作线索，直达详情页才自动入库）
    if (sources.rss && sources.rss.enabled) {
        const engines = Array.isArray(sources.rss.engines) ? sources.rss.engines : ['googleNews'];
        const queries = Array.isArray(sources.rss.queries) ? sources.rss.queries : [];
        const seenLeadUrl = new Set();
        for (const query of queries) {
            for (const engine of engines) {
                const encoded = encodeURIComponent(query);
                const feedUrl = engine === 'bingNews'
                    ? 'https://www.bing.com/news/search?q=' + encoded + '&format=RSS'
                    : 'https://news.google.com/rss/search?q=' + encoded + '&hl=zh-CN&gl=CN&ceid=CN:zh-Hans';
                try {
                    const response = await fetchText(feedUrl, timeoutMs);
                    if (!response.ok) {
                        errors.push(engine + ' 搜索失败（HTTP ' + response.status + '）：' + query);
                        continue;
                    }
                    const parsed = parseRssItems(response.text);
                    stats.rssHits += parsed.length;
                    for (const item of parsed) {
                        if (!matchesScope(item.title + ' ' + item.summary, config)) continue;
                        if (seenLeadUrl.has(item.url)) continue;
                        seenLeadUrl.add(item.url);
                        if (isDirectDetailUrl(item.url, config)) {
                            const check = await verifyDetailUrl(item.url, config, timeoutMs);
                            if (check.valid) {
                                const mainText = extractMainText(check.text, config);
                                const extracted = extractFromPage(mainText, item.title, check.finalUrl);
                                extracted.publish_time = item.published || extracted.publish_time;
                                extracted.digest = makeDigest(extracted);
                                candidates.push(extracted);
                                stats.verified += 1;
                            } else {
                                stats.rejected += 1;
                            }
                        } else {
                            leads.push({
                                title: item.title,
                                leadUrl: item.url,
                                source: item.source || engine,
                                published: item.published || '',
                                query,
                                foundAt: new Date().toISOString(),
                            });
                        }
                    }
                } catch (error) {
                    errors.push(engine + ' 搜索异常：' + query + '（' + (error && error.message ? error.message : String(error)) + '）');
                }
            }
        }
    }

    return { candidates, leads, errors, stats };
}

module.exports = {
    collectCandidates,
    verifyDetailUrl,
    normalizeInboxItem,
    makeDigest,
    inferPlatform,
    inferCategory,
    matchesScope,
    isDirectDetailUrl,
    stripTags,
    extractMainText,
    fetchText,
    parseRssItems,
    readJson,
};
