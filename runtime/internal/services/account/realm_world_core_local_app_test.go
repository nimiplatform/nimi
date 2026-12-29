package account

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestLocalAppWorldCoreListPreservesLargeCanonicalSettingsAndDiscovery(t *testing.T) {
	setting := strings.Repeat("雨", 24_000)
	if len(setting) <= 64*1024 {
		t.Fatal("regression prose must exceed the former UTF-8 field limit")
	}
	rows := make([]string, 50)
	for index := range rows {
		rows[index] = strings.Replace(validLocalAppWorldCoreJSON(fmt.Sprintf("world-%d", index)),
			`"presentation":{}`, `"presentation":{},"narrative":{"setting":"`+setting+`"},"discovery":{"topicIds":["journey"]}`, 1)
	}
	body := "[" + strings.Join(rows, ",") + "]"
	if len(body) <= 1<<20 {
		t.Fatal("regression page must exceed the former limit")
	}
	response := projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: true, ResponseJson: body, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED, HttpStatus: 200,
	})
	if !response.GetAccepted() {
		t.Fatal("valid canonical world page rejected")
	}
	var worlds []map[string]any
	if err := json.Unmarshal([]byte(response.GetResponseJson()), &worlds); err != nil || len(worlds) != len(rows) {
		t.Fatal("world page was not preserved")
	}
	core := worlds[len(worlds)-1]["core"].(map[string]any)
	if core["narrative"].(map[string]any)["setting"] != setting || core["discovery"].(map[string]any)["topicIds"].([]any)[0] != "journey" {
		t.Fatal("canonical prose or discovery metadata was changed")
	}
}

func TestLocalAppWorldCoreListProjectsOnlyExactDTOs(t *testing.T) {
	owned := worldCreatorTestRecord(t, validLocalAppWorldCoreJSON("world-1"))
	readOnly := worldCreatorTestRecord(t, validLocalAppWorldCoreJSON("OASIS"))
	readOnly["origin"] = map[string]any{"kind": "system", "sourceId": "OASIS"}
	readOnly["visibility"], readOnly["canEdit"] = "public", false
	want := []map[string]any{owned, readOnly}
	response := projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: true, ResponseJson: worldCreatorTestJSON(t, want),
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
		HttpStatus:        200,
	})
	var got []map[string]any
	if !response.GetAccepted() || response.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED ||
		json.Unmarshal([]byte(response.GetResponseJson()), &got) != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("exact WorldCore projection = %+v", response)
	}
}

func TestLocalAppWorldCoreListProjectsVisualIdentityAndSceneSpatial(t *testing.T) {
	const identity = `{"artMedium":"ink","materialArchitecture":"timber","lightingAtmosphere":"mist","styleBoundaries":["muted"],"sonicMood":"quiet"}`
	const spatial = `{"settingType":"mixed","connectedSceneIds":["scene-b"]}`
	world := strings.Replace(validLocalAppWorldCoreJSON("world-1"), `"presentation":{}`, `"presentation":{"visualIdentity":`+identity+`}`, 1)
	world = strings.Replace(world, `"scenes":[]`, `"scenes":[{"sceneId":"scene-a","name":"Shore","summary":"A harbor","spatial":`+spatial+`},{"sceneId":"scene-b","name":"Bay","summary":"Coastal waters"}]`, 1)
	project := func(row string) *runtimev1.InvokeRealmUnaryResponse {
		return projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
			Accepted: true, ResponseJson: "[" + row + "]", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
			AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED, HttpStatus: 200,
		})
	}
	response := project(world)
	if !response.GetAccepted() {
		t.Fatal("canonical visual identity and spatial metadata rejected")
	}
	var rows []struct {
		Core struct {
			Presentation struct{ VisualIdentity map[string]any }
			Scenes       []struct{ Spatial map[string]any }
		}
	}
	if err := json.Unmarshal([]byte(response.GetResponseJson()), &rows); err != nil || len(rows) != 1 || len(rows[0].Core.Scenes) != 2 {
		t.Fatal("world page lost its scene records")
	}
	for _, pair := range []struct {
		raw string
		got map[string]any
	}{{identity, rows[0].Core.Presentation.VisualIdentity}, {spatial, rows[0].Core.Scenes[0].Spatial}} {
		var want map[string]any
		if json.Unmarshal([]byte(pair.raw), &want) != nil || !reflect.DeepEqual(pair.got, want) {
			t.Fatal("metadata changed during projection")
		}
	}
	for name, change := range map[string][2]string{
		"unknown identity field": {`"artMedium":"ink"`, `"artMedium":"ink","privateField":"hidden"`},
		"missing required field": {`"lightingAtmosphere":"mist",`, ""},
		"invalid optional field": {`"sonicMood":"quiet"`, `"sonicMood":null`},
		"empty boundaries":       {`["muted"]`, `[]`}, "blank boundary": {`["muted"]`, `[" "]`},
		"unknown spatial field": {`"settingType":"mixed"`, `"settingType":"mixed","privateField":"hidden"`},
		"unknown setting type":  {`"mixed"`, `"other"`}, "invalid scene reference": {`["scene-b"]`, `[{}]`},
	} {
		t.Run(name, func(t *testing.T) {
			response := project(strings.Replace(world, change[0], change[1], 1))
			if response.GetAccepted() || response.GetReasonCode() != runtimev1.ReasonCode_REALM_CONTRACT_INVALID || response.GetResponseJson() != "" {
				t.Fatal("invalid nested metadata escaped the protected projection")
			}
		})
	}
}

func TestLocalAppWorldCoreListPreservesHeroResourceReference(t *testing.T) {
	raw := strings.Replace(validLocalAppWorldCoreJSON("world-with-hero"),
		`"presentation":{}`, `"presentation":{"heroResourceRef":"hero-image"}`, 1)
	raw = strings.Replace(raw, `"resourceRefs":[]`,
		`"resourceRefs":[{"refId":"hero-image","kind":"image"}]`, 1)
	response := projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: true, ResponseJson: "[" + raw + "]",
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
		HttpStatus:        200,
	})
	if !response.GetAccepted() || !strings.Contains(response.GetResponseJson(), `"heroResourceRef":"hero-image"`) {
		t.Fatalf("canonical hero resource reference was rejected or lost: %+v", response)
	}
}

func TestLocalAppWorldCoreCreateProjectsOnlyOneExactDTO(t *testing.T) {
	response := projectLocalAppWorldCoreCreateResponse(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: true, ResponseJson: validLocalAppWorldCoreJSON("world-created"),
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
		HttpStatus:        201,
	})
	if !response.GetAccepted() || response.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED ||
		!strings.Contains(response.GetResponseJson(), `"id":"world-created"`) {
		t.Fatalf("exact created WorldCore projection = %+v", response)
	}
}

func TestLocalAppWorldCoreListPreservesNullableLorebookDeclaration(t *testing.T) {
	raw := strings.Replace(validLocalAppWorldCoreJSON("world-existing"),
		`"lorebookDeclaration":{"identityBaseSetting":"A test world.","rolePlacements":[],"worldRules":[]}`,
		`"lorebookDeclaration":null`, 1)
	response := projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: true, ResponseJson: "[" + raw + "]",
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
		HttpStatus:        200,
	})
	if !response.GetAccepted() || !strings.Contains(response.GetResponseJson(), `"lorebookDeclaration":null`) {
		t.Fatalf("nullable WorldCore declaration was rejected or changed: %+v", response)
	}
}

func TestLocalAppWorldCoreListRejectsUnknownMissingAndCredentialAdjacentDTOsWithoutRawBody(t *testing.T) {
	valid := validLocalAppWorldCoreJSON("world-1")
	for name, raw := range map[string]string{
		"missing edit access":            strings.Replace(valid, `"canEdit":true,`, ``, 1),
		"malformed edit access":          strings.Replace(valid, `"canEdit":true`, `"canEdit":"true"`, 1),
		"missing lorebook declaration":   strings.Replace(valid, `"lorebookDeclaration":{"identityBaseSetting":"A test world.","rolePlacements":[],"worldRules":[]},`, ``, 1),
		"malformed lorebook declaration": strings.Replace(valid, `"identityBaseSetting":"A test world."`, `"identityBaseSetting":null`, 1),
		"malformed hero reference":       strings.Replace(valid, `"presentation":{}`, `"presentation":{"heroResourceRef":7}`, 1),
		"unknown presentation field":     strings.Replace(valid, `"presentation":{}`, `"presentation":{"heroResourceRef":"hero-image","unknownField":"private"}`, 1),
		"unknown":                        strings.Replace(valid, `"id":"world-1"`, `"id":"world-1","privateField":"private"`, 1),
		"missing":                        strings.Replace(valid, `,"authoring":{"source":"manual"}`, ``, 1),
		"duplicate":                      strings.Replace(valid, `"id":"world-1"`, `"id":"world-1","id":"other"`, 1),
		"signed uri":                     strings.Replace(valid, `"resourceRefs":[]`, `"resourceRefs":[],"externalRefs":[{"refId":"asset","kind":"image","uri":"https://cdn.example/a.png?token=secret"}]`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			response := projectLocalAppWorldCoreListResponse(&runtimev1.InvokeRealmUnaryResponse{
				Accepted: true, ResponseJson: "[" + raw + "]",
				ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
				AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
				HttpStatus:        200,
			})
			if response.GetAccepted() || response.GetResponseJson() != "" ||
				response.GetReasonCode() != runtimev1.ReasonCode_REALM_CONTRACT_INVALID ||
				response.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_CONTRACT_FAILED ||
				strings.Contains(response.GetErrorMessage(), "private") || strings.Contains(response.GetErrorMessage(), "token") {
				t.Fatalf("%s response = %+v", name, response)
			}
		})
	}
}

func TestLocalAppWorldCoreCreateRejectsMalformedAndCredentialAdjacentDTOs(t *testing.T) {
	valid := validLocalAppWorldCoreJSON("world-created")
	for name, raw := range map[string]string{
		"list instead of object": "[" + valid + "]",
		"unknown field":          strings.Replace(valid, `"id":"world-created"`, `"id":"world-created","rawBody":"private"`, 1),
		"duplicate field":        strings.Replace(valid, `"id":"world-created"`, `"id":"world-created","id":"other"`, 1),
		"signed uri":             strings.Replace(valid, `"resourceRefs":[]`, `"resourceRefs":[],"externalRefs":[{"refId":"asset","kind":"image","uri":"https://cdn.example/a.png?token=secret"}]`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			response := projectLocalAppWorldCoreCreateResponse(&runtimev1.InvokeRealmUnaryResponse{
				Accepted: true, ResponseJson: raw,
				ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
				AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
				HttpStatus:        201,
			})
			if response.GetAccepted() || response.GetResponseJson() != "" ||
				response.GetReasonCode() != runtimev1.ReasonCode_REALM_CONTRACT_INVALID ||
				strings.Contains(response.GetErrorMessage(), "private") || strings.Contains(response.GetErrorMessage(), "token") {
				t.Fatalf("%s response = %+v", name, response)
			}
		})
	}
}

func TestLocalAppWorldCoreFailureProjectionDropsRawOwnerDetail(t *testing.T) {
	response := sanitizeLocalAppWorldCoreFailure(&runtimev1.InvokeRealmUnaryResponse{
		Accepted: false, ReasonCode: runtimev1.ReasonCode_REALM_REQUEST_REJECTED,
		AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_REQUEST_REJECTED,
		HttpStatus:        422, ErrorMessage: `{"error":"private business body","token":"secret"}`,
	})
	if response.GetAccepted() || response.GetReasonCode() != runtimev1.ReasonCode_REALM_REQUEST_REJECTED ||
		response.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_REQUEST_REJECTED ||
		response.GetHttpStatus() != 422 || response.GetErrorMessage() != "" || response.GetResponseJson() != "" {
		t.Fatalf("sanitized owner failure = %+v", response)
	}
}

func validLocalAppWorldCoreJSON(id string) string {
	return `{
		"id":"` + id + `","schemaVersion":"1","contentRevision":0,"contentHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"origin":{"kind":"manual"},"visibility":"private","creatorId":"account-1","canEdit":true,
		"lorebookDeclaration":{"identityBaseSetting":"A test world.","rolePlacements":[],"worldRules":[]},
		"core":{
			"identity":{"name":"Test World","summary":"A test world"},
			"presentation":{},
			"ontology":{"entityKinds":[],"relationshipTypes":[]},
			"timeModel":{"mode":"static","label":"Year 1"},
			"timeline":{"events":[]},"entities":[],"relationships":[],"systems":[],"scenes":[],
			"assets":{"resourceRefs":[],"intents":[]},"authoring":{"source":"manual"}
		},
		"createdAt":"2026-08-06T00:00:00Z","updatedAt":"2026-08-06T00:00:00Z"
	}`
}

// Shape regression fixtures run through the same production creator projection.
func projectLocalAppWorldCoreListResponse(response *runtimev1.InvokeRealmUnaryResponse) *runtimev1.InvokeRealmUnaryResponse {
	return projectLocalAppWorldCreatorResponse(LocalAppOperationRealmWorldCoreList, realmUnaryRequestJSON{}, "account-1", response)
}

func projectLocalAppWorldCoreCreateResponse(response *runtimev1.InvokeRealmUnaryResponse) *runtimev1.InvokeRealmUnaryResponse {
	return projectLocalAppWorldCreatorResponse(LocalAppOperationRealmWorldCoreCreate, realmUnaryRequestJSON{Body: []byte(`{"id":"world-created"}`)}, "account-1", response)
}
