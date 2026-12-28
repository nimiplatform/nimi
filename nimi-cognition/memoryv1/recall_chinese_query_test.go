package memoryv1

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

const chineseProjectRecallQuery = "请从你当前获准读取的长期记忆中，找出这轮开发验收项目的代号，保存一份标题为“已存测试项目名”的短 Markdown 新成果：第一行写找到的代号，第二行写依据来自哪条已提交的长期记忆。如未获得该信息，请明确写“未找到”，不要猜测。此次委托不提供代号本身；不读取规范聊天，不查询外部服务，不访问其他工作成果，也不改变任何已有记忆或旧成果。实际保存后简短说明。"

func TestFTSRecallSingleHanCharacterRanksRelevanceAndOccurrence(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, first, second string
		yearsOlder          int
	}{
		{"equally relevant older fact entered later", "我喜欢喝绿茶。", "我喜欢喝红茶。", 2},
		{"more occurrences at equal age", "我喜欢茶叶茶汤。", "我喜欢牛奶茶汤。", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
			core, err := Open(t.TempDir(), WithClock(func() time.Time { return now }))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := core.Close(); err != nil {
					t.Error(err)
				}
			})
			bank := ensureTestBank(t, core, "han-ranking")
			occurred := now
			for i, text := range []string{tc.first, tc.second} {
				seq := uint64(i + 1)
				id := fmt.Sprintf("han-%d", seq)
				req := testCommit(bank, seq, id, "remember-"+id, text)
				req.CommittedAt = occurred.AddDate(-i*tc.yearsOlder, 0, 0)
				if _, err := core.ReceiveCommittedEvent(ctx, req); err != nil {
					t.Fatal(err)
				}
				if result, err := core.ExecuteRemember(ctx, req.OperationID); err != nil || len(result.AffectedMemoryRefs) != 1 {
					t.Fatalf("remember %s: %+v, %v", id, result, err)
				}
				now = now.Add(time.Minute)
			}
			caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
			result, err := core.Recall(ctx, testRecallRequest(bank, "single-han", "茶", 2, caps), nil)
			if err != nil || len(result.Hits) != 2 || result.Hits[0].Content != tc.first || result.Hits[1].Content != tc.second {
				t.Fatalf("single-character Recall: %+v, %v", result, err)
			}
		})
	}
}

func TestFTSRecallChineseNaturalQuestionRanksLexicalTopicsWithinExactBank(t *testing.T) {
	ctx := context.Background()
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "binding-chinese-question")
	want := rememberText(t, core, bank, 1, "请记住：这轮开发验收项目的代号是银桥青叶。")
	rememberText(t, core, bank, 2, "请记住：项目启动仪式安排在周三。")
	rememberText(t, core, bank, 3, "请记住：我喜欢山间徒步。")
	other := ensureTestBank(t, core, "binding-other-question")
	foreign := testCommit(other, 1, "foreign-chinese-event", "foreign-chinese-commit", "请记住：开发验收项目的代号来自另一位伙伴。")
	if _, err := core.ReceiveCommittedEvent(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	if _, err := core.ExecuteRemember(ctx, foreign.OperationID); err != nil {
		t.Fatal(err)
	}
	// The existing lexical index already contains Han bigrams. fts-2 changes
	// only query compilation, so its first Recall must reuse this ready version.
	var priorGeneration string
	var priorVersion uint64
	if err := core.db.QueryRowContext(ctx, `SELECT generation_ref, canonical_version FROM memory_derived_generations WHERE bank_ref = ? AND kind = 'fts' AND status = 'ready'`, bank.BankRef).Scan(&priorGeneration, &priorVersion); err != nil {
		t.Fatal(err)
	}
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	for index, query := range []string{chineseProjectRecallQuery, "找出本次开发验收项目代号", "开发验收项目代号"} {
		request := testRecallRequest(bank, fmt.Sprintf("chinese-natural-%d", index), query, 1, caps)
		result, err := core.Recall(ctx, request, nil)
		if err != nil || result.Outcome != OutcomeReady || result.Pipeline != PipelineRecallFTS || len(result.Hits) != 1 || result.Hits[0].MemoryRef != want || result.Hits[0].BankRef != bank.BankRef {
			t.Fatalf("natural Chinese query lost bounded relevance or bank isolation: result=%+v err=%v", result, err)
		}
	}
	wrongBank := testRecallRequest(bank, "chinese-wrong-bank", "开发验收项目代号", 8, caps)
	wrongBank.BankRef = other.BankRef
	if result, err := core.Recall(ctx, wrongBank, nil); err == nil || len(result.Hits) != 0 {
		t.Fatal("mismatched binding read another bank")
	}
	wrongLife := testRecallRequest(bank, "chinese-wrong-life", "开发验收项目代号", 8, caps)
	wrongLife.LifecycleRef = "old-lifecycle"
	if result, err := core.Recall(ctx, wrongLife, nil); !IsOutcome(err, OutcomeConflict) || len(result.Hits) != 0 {
		t.Fatal("stale lifecycle returned Chinese hits")
	}
	var revision string
	if err := core.db.QueryRowContext(ctx, `SELECT algorithm_revision FROM memory_operation_routes WHERE operation_id = 'chinese-natural-0'`).Scan(&revision); err != nil || revision != "fts-6" {
		t.Fatalf("query revision not bound: %q %v", revision, err)
	}
	var currentGeneration string
	var currentVersion, canonicalVersion uint64
	if err := core.db.QueryRowContext(ctx, `SELECT g.generation_ref, g.canonical_version, b.canonical_version FROM memory_derived_generations g JOIN memory_banks b ON b.bank_ref = g.bank_ref WHERE g.bank_ref = ? AND g.kind = 'fts' AND g.status = 'ready'`, bank.BankRef).Scan(&currentGeneration, &currentVersion, &canonicalVersion); err != nil || currentGeneration != priorGeneration || currentVersion != priorVersion || canonicalVersion != priorVersion {
		t.Fatalf("query revision rebuilt the ready index or changed canonical Memory: generation=%q version=%d canonical=%d err=%v", currentGeneration, currentVersion, canonicalVersion, err)
	}
}

func TestFTSRecallChineseNaturalQuestionKeepsEscapingBoundsAndForget(t *testing.T) {
	ctx := context.Background()
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "binding-chinese-escaping")
	want := rememberText(t, core, bank, 1, "请记住：开发验收项目代号是晨露。")
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	query := `请查询开发验收项目代号" OR * NOT (other) :^`
	result, err := core.Recall(ctx, testRecallRequest(bank, "chinese-quoted", query, 1, caps), nil)
	if err != nil || result.Outcome != OutcomeReady || len(result.Hits) != 1 || result.Hits[0].MemoryRef != want {
		t.Fatalf("query metacharacters escaped FTS compilation: %+v %v", result, err)
	}
	for index, unrelated := range []string{"冰川火山月球轨道", `"*()`, `OR NOT NEAR :^ *`} {
		result, err := core.Recall(ctx, testRecallRequest(bank, fmt.Sprintf("chinese-no-hits-%d", index), unrelated, 8, caps), nil)
		if err != nil || result.Outcome != OutcomeNoHits || len(result.Hits) != 0 {
			t.Fatalf("unrelated input manufactured ready hits: %+v %v", result, err)
		}
	}
	var long strings.Builder
	for index := range 5000 {
		long.WriteRune(rune(0x4e00 + index))
	}
	long.WriteString("，开发验收项目代号")
	result, err = core.Recall(ctx, testRecallRequest(bank, "chinese-bounded-long", long.String(), 1, caps), nil)
	if err != nil || len(result.Hits) != 1 || result.Hits[0].MemoryRef != want {
		t.Fatalf("bounded long query failed: %+v %v", result, err)
	}
	if _, err := core.ForgetExact(ctx, ForgetRequest{OperationID: "forget-chinese-question", BindingRef: bank.BindingRef, BankRef: bank.BankRef, LifecycleRef: bank.LifecycleRef, TargetMemoryRefs: []string{want}, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	if err := core.RebuildFTS(ctx, bank.BankRef); err != nil {
		t.Fatal(err)
	}
	result, err = core.Recall(ctx, testRecallRequest(bank, "chinese-after-forget", query, 8, caps), nil)
	if err != nil || result.Outcome != OutcomeNoHits || len(result.Hits) != 0 {
		t.Fatalf("forgotten Chinese memory returned: %+v %v", result, err)
	}
}

func TestRecallOwnAddressLexicallyWithoutRewritingMemory(t *testing.T) {
	ctx := context.Background()
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "address-lexical")
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	wanted := rememberText(t, core, bank, 1, "我叫小禾。请帮我记住，蓝盒的第三下自行车铃要留。")
	rememberText(t, core, bank, 2, "请记住：他叫我周三还书。")
	rememberText(t, core, bank, 3, "请记住：猫的名字是小黑。")
	first := "我回来了。记得我怎么称呼吗？上回我托你办的事，具体是怎么交代的？"
	pinned := testRecallRequest(bank, "prior-address-query", first, 3, caps)
	_, err := core.bindRoute(ctx, routeBindingRequest{OperationID: pinned.OperationID, OperationKind: "recall", BankRef: bank.BankRef, Pipeline: PipelineRecallFTS, AlgorithmRevision: "fts-3", Snapshot: caps, OperationRequest: recallRouteRequest{BindingRef: pinned.BindingRef, LifecycleRef: pinned.LifecycleRef, Subject: pinned.Subject, Query: pinned.Query, Limit: pinned.Limit}})
	if err != nil {
		t.Fatal(err)
	}
	for i, q := range []string{first, "你平常怎么称呼我？", "你还记得我的名字吗？", "What do you call me?"} {
		result, err := core.Recall(ctx, testRecallRequest(bank, fmt.Sprintf("address-%d", i), q, 4, caps), nil)
		if err != nil || result.Outcome != OutcomeReady || len(result.Hits) == 0 || result.Hits[0].MemoryRef != wanted || result.Pipeline != PipelineRecallFTS {
			t.Errorf("did not retrieve self-introduction for %q: %+v, %v", q, result, err)
		}
	}
	assertNoHits := func(req RecallRequest) {
		t.Helper()
		result, err := core.Recall(ctx, req, nil)
		if err != nil || result.Outcome != OutcomeNoHits || len(result.Hits) != 0 {
			t.Fatalf("unexpected name expansion %q: %+v, %v", req.Query, result, err)
		}
	}
	assertNoHits(pinned)
	slots := testRecallRequest(bank, "unrelated-slot", first, 2, caps)
	slots.FilterSlotKeys = true
	slots.AllowedSlotKeys = []string{"session_ref:another"}
	assertNoHits(slots)
	other := ensureTestBank(t, core, "other-address")
	foreign := testCommit(other, 1, "foreign-name", "foreign-name-op", "我叫白露。")
	if _, err := core.ReceiveCommittedEvent(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	if _, err := core.ExecuteRemember(ctx, foreign.OperationID); err != nil {
		t.Fatal(err)
	}
	correction := testCorrectionCommit(bank, 4, "address-correction", "op-address-correction", wanted, "Please call me Rowan.")
	if _, err := core.ReceiveCommittedEvent(ctx, correction); err != nil {
		t.Fatal(err)
	}
	updated, err := core.ExecuteRemember(ctx, correction.OperationID)
	if err != nil || len(updated.AffectedMemoryRefs) != 1 {
		t.Fatalf("correction: %+v %v", updated, err)
	}
	resp, err := core.Recall(ctx, testRecallRequest(bank, "corrected-address", first, 3, caps), nil)
	if err != nil || len(resp.Hits) != 1 || resp.Hits[0].Content != "Please call me Rowan." {
		t.Fatalf("wrong corrected name: %+v %v", resp, err)
	}
	if _, err := core.ForgetExact(ctx, ForgetRequest{OperationID: "forget-address", BindingRef: bank.BindingRef, BankRef: bank.BankRef, LifecycleRef: bank.LifecycleRef, TargetMemoryRefs: []string{resp.Hits[0].MemoryRef}, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	if err := core.RebuildFTS(ctx, bank.BankRef); err != nil {
		t.Fatal(err)
	}
	assertNoHits(testRecallRequest(bank, "forgotten-address", first, 3, caps))
}

func TestFTSDoesNotConfuseTheSpeakerWithOtherPeople(t *testing.T) {
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "pronoun-direction")
	rememberText(t, core, bank, 1, "叫我阿桃就好。")
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	for i, q := range []string{"我怎么称呼你？", "我怎么称呼 你？", "应该怎么称呼她？", "我该怎么称呼你们？", "What is your name?", "今天风大吗？"} {
		result, err := core.Recall(context.Background(), testRecallRequest(bank, fmt.Sprintf("other-pronoun-%d", i), q, 2, caps), nil)
		if err != nil || len(result.Hits) != 0 || result.Outcome != OutcomeNoHits {
			t.Errorf("unrelated address %q: %+v, %v", q, result, err)
		}
	}
}

func TestFTSAddressExpansionDoesNotDisplaceStrongerLiteralMatch(t *testing.T) {
	ctx := t.Context()
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "mixed-address")
	rememberText(t, core, bank, 1, "请记住：叫我明天去取快递。")
	literal := rememberText(t, core, bank, 2, "请记住：青山计划的集合地点是北门。")
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	req := testRecallRequest(bank, "prior-mixed", "怎么称呼我？青山？", 1, caps)
	_, err := core.bindRoute(ctx, routeBindingRequest{
		OperationID: req.OperationID, OperationKind: "recall", BankRef: bank.BankRef, Pipeline: PipelineRecallFTS, AlgorithmRevision: "fts-4", Snapshot: caps,
		OperationRequest: recallRouteRequest{BindingRef: req.BindingRef, LifecycleRef: req.LifecycleRef, Subject: req.Subject, Query: req.Query, Limit: req.Limit},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result, err := core.Recall(ctx, req, nil); !IsOutcome(err, OutcomeUnsupported) || len(result.Hits) != 0 {
		t.Fatalf("retired name ranking silently changed: %+v %v", result, err)
	}
	req.OperationID = "current-mixed"
	result, err := core.Recall(ctx, req, nil)
	if err != nil || len(result.Hits) != 1 || result.Hits[0].MemoryRef != literal {
		t.Fatalf("expected the literal match: %+v %v", result, err)
	}
}

func TestPersonalAddressQuestionsDoNotTurnIntoNameStatements(t *testing.T) {
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "address-questions")
	ctx := context.Background()
	questions := []string{
		"你叫我什么？", "叫我啥？", "我叫小禾吗？", "我的名字是小禾？",
		"我叫什么名字？", "还记得我的名字是什么吗？", "你还记得我叫什么吗？",
		"我叫什么名字来着？", "你知道我叫啥吗？", "Do you remember what my name is?", "Do you know what my name is ?",
	}
	for i, text := range questions {
		id := fmt.Sprintf("implicit-question-%d", i)
		req := testCommit(bank, uint64(i+1), "question-event-"+id, "op-"+id, text)
		if _, err := core.ReceiveCommittedEvent(ctx, req); err != nil {
			t.Fatal(err)
		}
		if result, err := core.ExecuteRemember(ctx, req.OperationID); err != nil || result.Outcome != OutcomeNoEffect || len(result.AffectedMemoryRefs) != 0 {
			t.Errorf("question became an assertion: %q outcome %s %v", text, result.Outcome, err)
		}
	}
	rememberText(t, core, bank, uint64(len(questions)+1), "我叫什么名字？请记住：我的名字是林早。")
}

func TestAddressQuestionRanksAnIntroductionBeforeUnrelatedVerbs(t *testing.T) {
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "speaker-name")
	wanted := rememberText(t, core, bank, 1, "我叫小禾。")
	rememberText(t, core, bank, 2, "我叫外卖不加香菜。")
	rememberText(t, core, bank, 3, "我叫你小鱼。")
	caps := CapabilitySnapshot{Available: []Capability{CapabilityFTSIndex}}
	for i, q := range []string{"怎么称呼我？", "你叫我什么？", "我叫什么名字？"} {
		result, err := core.Recall(t.Context(), testRecallRequest(bank, fmt.Sprintf("speaker-%d", i), q, 1, caps), nil)
		if err != nil || len(result.Hits) != 1 || result.Hits[0].MemoryRef != wanted {
			t.Errorf("wrong self-introduction for %q: %+v %v", q, result.Hits, err)
		}
	}
}

func TestAddressQueryOnlyExpandsExplicitCurrentUserFacts(t *testing.T) {
	for _, fact := range []struct {
		text string
		want bool
	}{
		{"我叫木棉，住在山脚。", true}, {"我的名字是卢安。", true}, {"请叫我小荷。", true}, {"My name is Ren.", true}, {"Call me Skye.", true},
		{"我叫小禾吗？", false}, {"我叫小禾吗？我叫小鹿。", true},
		{"你记得我叫什么吗？", false}, {"请记住：我叫了辆车。", false}, {"请记住，客人叫我周三来。", false}, {"Please call me back tomorrow.", false},
	} {
		m := Memory{EpistemicStatus: EpistemicExplicit, ScopeTag: ScopeTagGlobalFact, Content: fact.text}
		if got := statedAddress(m) != noAddress; got != fact.want {
			t.Errorf("address classification for %q: %v", fact.text, got)
		}
		m.EpistemicStatus = EpistemicInferred
		if statedAddress(m) != noAddress {
			t.Fatal("inference promoted to address declaration")
		}
		m.EpistemicStatus = EpistemicExplicit
		m.ScopeTag = ScopeTagSessionPointer
		if statedAddress(m) != noAddress {
			t.Fatal("session label promoted to name")
		}
	}
}

func TestAddressQuestionKeepsPreviouslyBoundRememberRevision(t *testing.T) {
	ctx := context.Background()
	core := openTestCore(t, t.TempDir())
	bank := ensureTestBank(t, core, "prior-remember")
	req := testCommit(bank, 1, "prior-name-event", "prior-name-op", "我叫什么名字？")
	if _, err := core.ReceiveCommittedEvent(ctx, req); err != nil {
		t.Fatal(err)
	}
	if _, err := core.bindRoute(ctx, routeBindingRequest{OperationID: req.OperationID, OperationKind: "remember", BankRef: bank.BankRef, Pipeline: PipelineRememberBaseline, AlgorithmRevision: "baseline-3", Snapshot: CapabilitySnapshot{Available: []Capability{}}}); err != nil {
		t.Fatal(err)
	}
	if result, err := core.ExecuteRemember(ctx, req.OperationID); err != nil || result.Outcome != OutcomeAdmitted {
		t.Fatalf("already bound operation changed %+v %v", result, err)
	}
}
