package memoryv1

import (
	"regexp"
	"strings"
)

// @nimi-authority: rule.nimi.cognition.memory.recall-self-address
// Expand the search vocabulary only for a question about the speaker.
// Direction matters: “我怎么称呼你” asks about the other person.
var (
	askAddressZH = regexp.MustCompile(`(?:(?:怎么|如何|怎样)称呼我|我(?:怎么|如何)称呼|我叫(?:什么|啥)(?:名字)?|` +
		`我的(?:名字|姓名|昵称)(?:是什么|叫什么|是啥)|(?:记得|知道)我的(?:名字|昵称|姓名))` +
		`(?:来着)?[啊呀呢吗嘛么]?[ \t]*(?:[，。？！、；,.?!;\n]|$)`)
	askAddressEN = regexp.MustCompile(`(?i)\b(?:what(?:['’]s| is) my (?:preferred )?name|` +
		`(?:remember|know) (?:my (?:preferred )?name|what my (?:preferred )?name is)|` +
		`what (?:do|should|can) you call me|how (?:do|should|can) you address me)[ \t]*(?:[.!?,;\n]|$)`)
	statedAddressZH = regexp.MustCompile(`(?:^|[。！？!?,，;；:：\n])\s*(?:请?记住[，,：:\s]*)?` +
		`(?:我叫(?:做)?|我的(?:名字|昵称|姓名)是|(?:以后)?(?:请|就)?(?:叫我|称呼我))` +
		`\s*[“‘「"]?([\p{L}\p{N}]+)`)
	statedAddressEN = regexp.MustCompile(`(?i)(?:^|[.?!,;:\n])\s*(?:please remember (?:that )?)?` +
		`(?:my (?:preferred )?name is|(?:please )?call me)\s+["“‘]?([\p{L}\p{N}]+)`)
)

func asksOwnName(query string) bool {
	return askAddressZH.MatchString(query) || askAddressEN.MatchString(query)
}

func withoutNameQuestions(text string) string {
	if !asksOwnName(text) {
		return text
	}
	// Keep clause boundaries for a separate, affirmative introduction.
	return askAddressEN.ReplaceAllString(askAddressZH.ReplaceAllString(text, "。"), ".")
}

// @nimi-authority: rule.nimi.cognition.memory.remember-name-question
type addressAwareRemember struct{ preferenceRemember }

func (addressAwareRemember) Revision() string { return "baseline-4" }

func (p addressAwareRemember) Plan(req CommitRequest, current []Memory) (MutationPlan, error) {
	if fact := req.Fact.Message; req.Fact.Kind == EventKindMessage && fact != nil && fact.Actor == ActorUser {
		text := committedMessageText(fact)
		if rest := withoutNameQuestions(text); rest != text && !baselineLongTermCue(rest) {
			if forbiddenMemoryContent(text) {
				return MutationPlan{Outcome: OutcomeRejected}, nil
			}
			return MutationPlan{Outcome: OutcomeNoEffect}, nil
		}
	}
	return p.preferenceRemember.Plan(req, current)
}

// Expansion terms are candidate selectors, never evidence on their own.
// Preserve the original saved message and all provenance on return.
func matchesStatedAddress(m Memory) bool {
	if m.EpistemicStatus != EpistemicExplicit || m.ScopeTag != ScopeTagGlobalFact {
		return false
	}
	statements := withoutNameQuestions(m.Content)
	// Exclude common requests to call someone or do something.
	for _, match := range statedAddressZH.FindAllStringSubmatch(statements, -1) {
		if !strings.HasPrefix(match[1], "了") && !strings.HasPrefix(match[1], "他") && !strings.HasPrefix(match[1], "她") &&
			!strings.HasPrefix(match[1], "什么") && !strings.HasPrefix(match[1], "人来") {
			return true
		}
	}
	for _, match := range statedAddressEN.FindAllStringSubmatch(statements, -1) {
		switch strings.ToLower(match[1]) {
		case "back", "later", "tomorrow", "when", "at", "on", "if", "please":
			continue
		}
		return true
	}
	return false
}

func addressCandidateQuery(query string) string {
	// Every entry is already an FTS term in the current document index.
	return query + " OR " + ftsQuery("我叫 叫我 名字 昵称 姓名 称呼 name call")
}
