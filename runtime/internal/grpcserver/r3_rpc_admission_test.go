package grpcserver

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc"
	"testing"
)

func TestLocalAuditWritersAreNotRegistered(t *testing.T) {
	server := grpc.NewServer()
	runtimev1.RegisterRuntimeLocalServiceServer(server, &runtimev1.UnimplementedRuntimeLocalServiceServer{})
	methods := server.GetServiceInfo()["nimi.runtime.v1.RuntimeLocalService"].Methods
	listed := false
	for _, method := range methods {
		switch method.Name {
		case "AppendInferenceAudit", "AppendRuntimeAudit":
			t.Fatal("retired audit writer is callable", method.Name)
		case "ListLocalAudits":
			listed = true
		}
	}
	if !listed {
		t.Fatal("local audit reader is missing")
	}
}
