//! 「查看屏幕」请求识别
//!
//! 屏幕采集是敏感能力，**不能只由前端把关**：前端为了体验会先判断一次，但只要 IPC 可达，
//! 绕过界面就能触发采集。因此判定规则在这里复刻一份，后端在采集入口与 LLM 发送边界
//! 各校验一次，前端那份退化为「提前告知用户」的优化。
//!
//! 规则与 `src/core/screenView.ts` 保持一致（宁可漏判也不误采集）：
//!
//! 1. 必须出现明确的屏幕指代（屏幕 / 显示器 / 桌面 / 全屏）；
//! 2. 同一分句（或整句兜底）出现明确的查看动作；
//! 3. 动作前没有否定词（「不要查看我的屏幕」不算授权）；
//! 4. 消息不是代码块 / 引用块（讨论粘贴进来的内容不构成授权）；
//! 5. 不是过去时陈述，也不是在开关该能力本身。

use std::sync::OnceLock;

use regex::Regex;

/// 屏幕本体指代。刻意**不包含**「代码 / 报错 / 文档 / 截图 / 页面 / 界面」，
/// 它们通常指用户粘贴进对话的内容，分析它们不代表允许截取当前屏幕。
fn screen_object_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(屏幕|显示器|桌面|全屏)").expect("屏幕指代正则非法"))
}

/// 自带请求语气的查看动词，命中即视为明确请求
fn view_verb_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(看看|看一下|看下|看一眼|瞄一眼|瞧一眼|瞧瞧|瞅瞅|查看|检查一下|核对一下|截屏|截个图|截图|识别)")
            .expect("查看动词正则非法")
    })
}

/// 单独出现的「看」只有在带祈使/询问语境时才算请求
fn bare_look_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"看").expect("裸看正则非法"))
}

fn request_marker_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(帮我|帮忙|拜托|请|麻烦|能否|能不能|可不可以|可以|能|要不要|允许|让你|想让你|现在)")
            .expect("祈使语境正则非法")
    })
}

/// 否定词：出现在动词之前即视为明确拒绝
fn negation_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(不要|不用|不需要|不必|没必要|别|甭|无需|勿|禁止|不能|不可以|不准|不想|没让你|不用你)")
            .expect("否定词正则非法")
    })
}

/// 询问/选择类短语本身含「不要」，比较否定时先剔除
fn question_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(要不要|是不是|可不可以|能不能|用不用|该不该)").expect("询问短语正则非法")
    })
}

/// 过去时/回顾语气：陈述已经看过，而不是请求现在截图
fn past_tense_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(已经|刚才|刚刚|昨天|前天|上次|之前|以前)[^，。！？!?\n]{0,6}(看看|看一下|看下|看一眼|查看|瞧瞧|瞅瞅)")
            .expect("过去时正则非法")
    })
}

/// 配置类意图：用户在开关该能力本身
fn disable_intent_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(关闭|关掉|禁用|取消|停用|开启|打开|修改|设置)[^，。！？!?\n]{0,6}(查看屏幕|截屏|截图|屏幕)")
            .expect("配置意图正则非法")
    })
}

/// 分句分隔符：逐句判断，避免「不要看报错，帮我看屏幕」被整句否定掉
fn clause_separator_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[。！？!?；;，,、\n\r]+").expect("分句正则非法"))
}

/// 消息本身是否属于「引用/粘贴内容」（代码块或引用块）
fn looks_like_quoted_content(text: &str) -> bool {
    if text.contains("```") {
        return true;
    }
    text.lines().any(|line| line.trim_start().starts_with('>'))
}

/// 分句内查找「查看动作」的起始下标（字符边界），找不到返回 None
fn find_view_verb_index(clause: &str) -> Option<usize> {
    if let Some(m) = view_verb_re().find(clause) {
        return Some(m.start());
    }
    // 只出现「看」时必须有祈使/询问语境，否则会把陈述句当成请求
    if bare_look_re().is_match(clause) && request_marker_re().is_match(clause) {
        return bare_look_re().find(clause).map(|m| m.start());
    }
    None
}

/// 判断动词之前是否出现否定词（「不要查看屏幕」中的「不要」）
fn is_negated_clause(clause: &str, verb_index: usize) -> bool {
    if verb_index == 0 {
        return false;
    }
    let prefix = &clause[..verb_index];
    let cleaned = question_token_re().replace_all(prefix, "");
    negation_re().is_match(cleaned.as_ref())
}

/// 判断单条用户消息是否属于「查看屏幕」类请求
pub fn is_screen_view_request(text: &str) -> bool {
    let normalized = text.trim();
    if normalized.is_empty() {
        return false;
    }
    if looks_like_quoted_content(normalized) {
        return false;
    }
    if past_tense_re().is_match(normalized) {
        return false;
    }
    if disable_intent_re().is_match(normalized) {
        return false;
    }

    for raw_clause in clause_separator_re().split(normalized) {
        let clause = raw_clause.trim();
        if clause.is_empty() || !screen_object_re().is_match(clause) {
            continue;
        }
        match find_view_verb_index(clause) {
            Some(index) if !is_negated_clause(clause, index) => return true,
            _ => continue,
        }
    }

    // 兜底：屏幕指代与显式动词分处不同分句（例：「屏幕上那个报错，帮我看一下」）
    if !screen_object_re().is_match(normalized) {
        return false;
    }
    match view_verb_re().find(normalized) {
        Some(m) => !is_negated_clause(normalized, m.start()),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::is_screen_view_request;

    /// 与前端 `src/core/screenView.test.ts` 逐条对齐：两端规则必须同源同效，
    /// 否则会出现「界面说不行、后端放行」或反之的错位。
    #[test]
    fn accepts_explicit_view_requests() {
        for text in [
            "帮我看看我的屏幕",
            "看一下当前屏幕",
            "能不能看看我桌面上有什么",
            "请查看屏幕",
            "你能看我的屏幕吗",
            "屏幕上那个报错是什么意思，帮我看一下",
        ] {
            assert!(is_screen_view_request(text), "应判定为请求: {text}");
        }
    }

    #[test]
    fn rejects_negations() {
        for text in [
            "不要查看我的屏幕",
            "别查看我的屏幕",
            "不需要查看屏幕",
            "我不想查看屏幕",
            "别再截图了",
            "不要看屏幕上的报错，帮我分析代码",
            "能不能不要查看我的屏幕",
        ] {
            assert!(!is_screen_view_request(text), "不应判定为请求: {text}");
        }
        // 询问语气里的「要不要」不是否定
        assert!(is_screen_view_request("要不要看看我的屏幕"));
    }

    #[test]
    fn rejects_pasted_or_quoted_material() {
        for text in [
            "帮我分析下面粘贴的代码",
            "看看这段代码有没有问题",
            "这张截图有什么问题",
            "这个报错怎么解决",
            "帮我看下这个文档的错别字",
            "帮我看看屏幕 ```\nlet a = 1\n```",
            "> 帮我看看屏幕\n这个报错怎么解",
        ] {
            assert!(!is_screen_view_request(text), "不应判定为请求: {text}");
        }
    }

    #[test]
    fn rejects_past_tense_statements() {
        for text in ["我刚才看了一下屏幕，没什么问题", "", "   ", "今天天气不错"] {
            assert!(!is_screen_view_request(text), "不应判定为请求: {text}");
        }
    }

    #[test]
    fn rejects_capability_toggle_intents() {
        for text in ["帮我关闭查看屏幕功能", "打开屏幕截图功能"] {
            assert!(!is_screen_view_request(text), "不应判定为请求: {text}");
        }
    }
}