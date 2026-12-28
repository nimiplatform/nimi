package memoryv1

import (
	"regexp"
	"strings"
	"unicode"
)

// @nimi-authority: rule.nimi.cognition.memory.recall-self-address
// Expand the search vocabulary only for a question about the speaker.
// Direction matters: “我怎么称呼你” asks about the other person.
var (
	askAddressZH = regexp.MustCompile(`(?:(?:怎么|如何|怎样)称呼我|我(?:怎么|如何)称呼|(?:我叫|叫我)(?:什么|啥)(?:名字)?|` +
		`我的(?:名字|姓名|昵称)(?:是什么|叫什么|是啥)|(?:记得|知道)我的(?:名字|昵称|姓名))` +
		`(?:来着)?[啊呀呢吗嘛么]?[ \t]*(?:[，。？！、；,.?!;\n]|$)`)
	// Confirmation questions can contain a plausible name, not an assertion.
	questionedNameZH = regexp.MustCompile(`(?:我叫|叫我|称呼我|我的(?:名字|昵称|姓名)是)[^，。？！、；,.?!;\n]*[?？]`)
	askAddressEN     = regexp.MustCompile(`(?i)\b(?:what(?:['’]s| is) my (?:preferred )?name|` +
		`(?:remember|know) (?:my (?:preferred )?name|what my (?:preferred )?name is)|` +
		`what (?:do|should|can) you call me|how (?:do|should|can) you address me)[ \t]*(?:[.!?,;\n]|$)`)
	statedAddressZH = regexp.MustCompile(`(?:^|[。！？!?,，;；:：\n])\s*(?:请?记住[，,：:\s]*)?` +
		`(?:(我叫(?:做)?|我的(?:名字|昵称|姓名)是)|(?:以后)?(?:请|就)?(?:叫我|称呼我))` +
		`\s*[“‘「"]?([\p{L}\p{N}]+)`)
	statedAddressEN = regexp.MustCompile(`(?i)(?:^|[.?!,;:\n])\s*(?:please remember (?:that )?)?` +
		`(?:(my (?:preferred )?name is)|(?:please )?call me)\s+["“‘]?([\p{L}\p{N}]+)`)
)

func asksOwnName(query string) bool {
	return askAddressZH.MatchString(query) || askAddressEN.MatchString(query)
}

func withoutNameQuestions(text string) string {
	text = questionedNameZH.ReplaceAllString(text, "。")
	if !asksOwnName(text) {
		return text
	}
	// Keep clause boundaries for a separate, affirmative introduction.
	return askAddressEN.ReplaceAllString(askAddressZH.ReplaceAllString(text, "。"), ".")
}

// @nimi-authority: rule.nimi.cognition.memory.remember-name-question
type addressAwareRemember struct{ preferenceRemember }

func (addressAwareRemember) Revision() string { return "baseline-5" }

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

type addressEvidence uint8

const (
	noAddress addressEvidence = iota
	addressRequest
	addressStatement
)

// "Call me" can introduce either a name or an unrelated request. Keep it
// searchable without giving it the weight of a first-person statement.
func statedAddress(m Memory) addressEvidence {
	if m.EpistemicStatus != EpistemicExplicit || m.ScopeTag != ScopeTagGlobalFact {
		return noAddress
	}
	statements := withoutNameQuestions(m.Content)
	evidence := noAddress
	// Bare 我叫 can also introduce a request. Do not boost a long clause
	// as if it were a compact name. Explicit 我的名字是 has no such limit.
	for _, match := range statedAddressZH.FindAllStringSubmatch(statements, -1) {
		if match[1] == "我叫" {
			name := []rune(match[2])
			if strings.ContainsRune("了你他她", name[0]) {
				continue
			}
			if unicode.Is(unicode.Han, name[0]) && len(name) > 4 {
				evidence = addressRequest
				continue
			}
		}
		if match[1] != "" {
			return addressStatement
		}
		evidence = addressRequest
	}
	for _, match := range statedAddressEN.FindAllStringSubmatch(statements, -1) {
		switch strings.ToLower(match[2]) {
		case "back", "later", "tomorrow", "when", "at", "on", "if", "please":
			continue
		}
		if match[1] != "" {
			return addressStatement
		}
		evidence = addressRequest
	}
	return evidence
}

func addressCandidateQuery(query string) string {
	// Every entry is already an FTS term in the current document index.
	return query + " OR " + ftsQuery("我叫 叫我 名字 昵称 姓名 称呼 name call")
}
