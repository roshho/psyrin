.DEFAULT_GOAL := verify

TARGETS := setup hooks dev build format format-check lint lint-backend lint-frontend typecheck test test-integration browser-setup test-e2e security secrets static dependencies verify verify-staged submission docker-config docker-build docker-up docker-down containers clean
.PHONY: $(TARGETS)
$(TARGETS):
	@python3 scripts/dev_checks.py $@
