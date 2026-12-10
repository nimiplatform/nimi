package nimillm

import (
	"encoding/json"
	"fmt"
	"strconv"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// The provider returns keyed answers. Public results follow the order of the
// submitted questions and candidates.
type decisionQuestionLayout struct {
	id         string
	levels     []string
	candidates []string
}

func decisionLayout(spec *runtimev1.TextDecideScenarioSpec) []decisionQuestionLayout {
	layout := make([]decisionQuestionLayout, 0, len(spec.GetQuestions()))
	for _, q := range spec.GetQuestions() {
		question := decisionQuestionLayout{id: q.GetId(), levels: q.GetScore().GetLevels()}
		for _, c := range q.GetChoice().GetCandidates() {
			question.candidates = append(question.candidates, c.GetId())
		}
		layout = append(layout, question)
	}
	return layout
}

func decodeDecisionAnswers(wireDialect string, questions []decisionQuestionLayout, rawAnswers json.RawMessage) (*runtimev1.TextDecisionResult, error) {
	invalid := func(field, format string, args ...any) (*runtimev1.TextDecisionResult, error) {
		return nil, dialectWireDecodeError(wireDialect, field, "provider decision output is invalid", fmt.Errorf(format, args...))
	}
	if len(questions) == 0 {
		return invalid("answers", "decision response has no submitted question layout")
	}
	answers, err := strictDialectJSONObject(rawAnswers)
	if err != nil {
		return invalid("answers", "decision response answers are invalid: %v", err)
	}
	if len(answers) != len(questions) {
		return invalid("answers", "decision response answers %d questions, want %d", len(answers), len(questions))
	}
	result := &runtimev1.TextDecisionResult{Answers: make([]*runtimev1.TextDecisionAnswer, 0, len(questions))}
	for _, question := range questions {
		field := "answers." + question.id
		rawAnswer, ok := answers[question.id]
		if !ok {
			return invalid(field, "decision response omits a submitted question")
		}
		answer, err := strictDialectJSONObject(rawAnswer)
		if err != nil {
			return invalid(field, "decision answer is not an object: %v", err)
		}
		answerType, err := strictDialectJSONString(answer["type"])
		if err != nil {
			return invalid(field+".type", "decision answer type is invalid: %v", err)
		}
		if len(question.levels) > 0 {
			if answerType != "score" {
				return invalid(field+".type", "expected score answer")
			}
			value, err := strictDialectJSONNumber(answer["score"])
			if err != nil {
				return invalid(field+".score", "missing or malformed score")
			}
			score, err := value.Float64()
			if err != nil || score < 0 || score > float64(len(question.levels)-1) {
				return invalid(field+".score", "score outside rubric")
			}
			probs, err := strictDialectJSONObject(answer["probabilities"])
			if err != nil || len(probs) != len(question.levels) {
				return invalid(field+".probabilities", "incomplete rubric distribution")
			}
			legend, err := strictDialectJSONObject(answer["legend"])
			if err != nil || len(legend) != len(question.levels) {
				return invalid(field+".legend", "incomplete rubric legend")
			}
			values := make([]float64, len(question.levels))
			for i, level := range question.levels {
				key := strconv.Itoa(i)
				got, err := strictDialectJSONString(legend[key])
				if err != nil || got != level {
					return invalid(field+".legend", "rubric level mismatch")
				}
				values[i], err = strictDialectJSONProbability(probs[key])
				if err != nil {
					return invalid(field+".probabilities", "invalid rubric probability")
				}
			}
			result.Answers = append(result.Answers, &runtimev1.TextDecisionAnswer{QuestionId: question.id, Result: &runtimev1.TextDecisionAnswer_Score{Score: &runtimev1.TextDecisionScoreAnswer{Score: score, Probabilities: values}}})
			continue
		}
		if len(question.candidates) == 0 {
			if answerType != "noul" {
				return invalid(field+".type", "boolean question received a %q answer", answerType)
			}
			probability, err := strictDialectJSONProbability(answer["noul"])
			if err != nil {
				return invalid(field+".noul", "boolean answer probability is invalid: %v", err)
			}
			result.Answers = append(result.Answers, &runtimev1.TextDecisionAnswer{
				QuestionId: question.id,
				Result: &runtimev1.TextDecisionAnswer_Boolean{Boolean: &runtimev1.TextDecisionBooleanAnswer{
					TrueProbability: probability,
				}},
			})
			continue
		}
		if answerType != "choice" {
			return invalid(field+".type", "choice question received a %q answer", answerType)
		}
		selected, err := strictDialectJSONString(answer["choice"])
		if err != nil {
			return invalid(field+".choice", "choice answer selection is invalid: %v", err)
		}
		probabilities, err := strictDialectJSONObject(answer["probabilities"])
		if err != nil {
			return invalid(field+".probabilities", "choice answer probabilities are invalid: %v", err)
		}
		if len(probabilities) != len(question.candidates) {
			return invalid(field+".probabilities", "choice answer covers %d candidates, want %d", len(probabilities), len(question.candidates))
		}
		ordered := make([]*runtimev1.TextDecisionCandidateProbability, 0, len(question.candidates))
		selectedSubmitted := false
		for _, candidate := range question.candidates {
			rawProbability, ok := probabilities[candidate]
			if !ok {
				return invalid(field+".probabilities", "choice answer omits a submitted candidate")
			}
			probability, err := strictDialectJSONProbability(rawProbability)
			if err != nil {
				return invalid(field+".probabilities", "choice candidate probability is invalid: %v", err)
			}
			if candidate == selected {
				selectedSubmitted = true
			}
			ordered = append(ordered, &runtimev1.TextDecisionCandidateProbability{CandidateId: candidate, Probability: probability})
		}
		if !selectedSubmitted {
			return invalid(field+".choice", "choice answer selects an unknown candidate")
		}
		result.Answers = append(result.Answers, &runtimev1.TextDecisionAnswer{
			QuestionId: question.id,
			Result: &runtimev1.TextDecisionAnswer_Choice{Choice: &runtimev1.TextDecisionChoiceAnswer{
				SelectedCandidateId: selected,
				Probabilities:       ordered,
			}},
		})
	}
	return result, nil
}
