package bedrocktarget

import "testing"

func TestNativeEndpointAndExplicitInvocation(t *testing.T) {
	for _, suffix := range []string{"", "/", "/openai/v1/", "/anthropic", "/anthropic/v1"} {
		base, err := Endpoint("https://bedrock-runtime.us-east-1.amazonaws.com" + suffix)
		if err != nil || base != "https://bedrock-runtime.us-east-1.amazonaws.com" || ControlEndpoint(base) != "https://bedrock.us-east-1.amazonaws.com/foundation-models" {
			t.Fatal(base, err)
		}
	}
	// GovCloud, China, and VPC HTTPS endpoints are admitted under standard endpoint policy.
	for _, raw := range []string{
		"https://bedrock-runtime.us-gov-west-1.amazonaws.com",
		"https://bedrock-runtime.cn-north-1.amazonaws.com.cn",
		"https://vpce-0123456789abcdef0.bedrock-runtime.us-east-1.vpce.amazonaws.com",
	} {
		if _, err := Endpoint(raw); err != nil {
			t.Fatalf("expected endpoint %q to be admitted: %v", raw, err)
		}
	}
	for _, raw := range []string{
		"https://user@bedrock-runtime.us-east-1.amazonaws.com",
		"http://bedrock-runtime.us-east-1.amazonaws.com",
		"https://bedrock-runtime.us-east-1.amazonaws.com/v1",
		"https://bedrock-runtime.us-east-1.amazonaws.com?region=eu-west-1",
	} {
		if _, err := Endpoint(raw); err == nil {
			t.Fatal("invalid endpoint admitted", raw)
		}
	}
	const model = "anthropic.claude-sonnet-5-5"
	for _, id := range []string{model, "us." + model, "global." + model, "eu." + model, "arn:aws:bedrock:us-east-1:123:inference-profile/name"} {
		if !ValidInvocation(model, id) {
			t.Fatalf("expected valid invocation %q to be admitted", id)
		}
	}
	// Day-0 unlisted Bedrock models are admitted by syntax without static allowlists.
	if !ValidInvocation("anthropic.claude-next-gen-v1:0", "us.anthropic.claude-next-gen-v1:0") {
		t.Fatal("expected Day-0 unlisted Bedrock invocation to be admitted")
	}
	for _, id := range []string{"", " global." + model, "us." + model + " ", "bad/../traversal", "us." + model + "?x=1"} {
		if ValidInvocation(model, id) {
			t.Fatal("malformed target admitted", id)
		}
	}
	const opus = "anthropic.claude-opus-5-5"
	if !InvocationRegionAllowed("https://bedrock-runtime.eu-west-2.amazonaws.com", opus, opus) ||
		!InvocationRegionAllowed("https://bedrock-runtime.us-east-1.amazonaws.com", opus, opus) {
		t.Fatal("valid region endpoint should not be hard-locked by static model map")
	}

	// Verify ControlEndpoint separation across GovCloud, China, VPC, and custom enterprise gateways.
	controlCases := map[string]string{
		"https://bedrock-runtime.us-gov-west-1.amazonaws.com":                         "https://bedrock.us-gov-west-1.amazonaws.com/foundation-models",
		"https://bedrock-runtime.cn-north-1.amazonaws.com.cn":                         "https://bedrock.cn-north-1.amazonaws.com.cn/foundation-models",
		"https://vpce-0123456789abcdef0.bedrock-runtime.us-east-1.vpce.amazonaws.com": "https://vpce-0123456789abcdef0.bedrock-runtime.us-east-1.vpce.amazonaws.com/foundation-models",
		"https://bedrock-proxy.corp.example.com":                                      "https://bedrock-proxy.corp.example.com/foundation-models",
	}
	for rawEP, wantControl := range controlCases {
		base, err := Endpoint(rawEP)
		if err != nil {
			t.Fatalf("Endpoint(%q) failed: %v", rawEP, err)
		}
		if got := ControlEndpoint(base); got != wantControl {
			t.Fatalf("ControlEndpoint(%q) = %q, want %q", base, got, wantControl)
		}
	}
}
