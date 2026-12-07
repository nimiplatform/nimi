package runtimecatalog

import "embed"

// CloudProvidersFS holds built-in Cloud provider catalog snapshots (runtime/catalog/cloud/*.yaml).
//
//go:embed cloud/*.yaml
var CloudProvidersFS embed.FS

// LocalOffersFS holds the built-in Local pure download offers catalog (runtime/catalog/local/offers.yaml).
//
//go:embed local/offers.yaml
var LocalOffersFS embed.FS
