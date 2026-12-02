package engine

import (
	"strings"
	"testing"
)

func TestBGERerankResultIndicesAndScores(t *testing.T) {
	valid := "{\"results\":[{\"index\":1,\"relevance_score\":2},{\"index\":0,\"relevance_score\":-2}]}"
	ranked, err := readBGERankings(strings.NewReader(valid), 2)
	if err != nil || ranked.Results[0].Index != 1 || ranked.Results[0].RelevanceScore <= 0.8 || ranked.Results[1].RelevanceScore >= 0.2 {
		t.Fatalf("ranked=%v err=%v", ranked, err)
	}
	for _, bad := range []string{strings.Replace(valid, "\"index\":0", "\"index\":1", 1), strings.Replace(valid, "\"index\":0", "\"index\":2", 1), strings.Replace(valid, ":-2", ":3", 1), "{\"results\":[]}"} {
		if _, err := readBGERankings(strings.NewReader(bad), 2); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	for _, suffix := range []string{"{}", strings.Repeat(" ", 1<<20)} {
		if _, err := readBGERankings(strings.NewReader(valid+suffix), 2); err == nil {
			t.Fatal("accepted a trailing JSON value or oversized response")
		}
	}
}
