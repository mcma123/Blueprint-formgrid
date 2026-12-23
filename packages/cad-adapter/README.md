# @formgrid/cad-adapter

SolidCraft integration (ADR-002): engine discovery and version pin, command registry from the
installed engine with Ajv validation, allowlist, isolated stdio MCP sessions with timeouts,
deterministic spec→command translator (parametric expressions), and `buildFromSpec`.
Tests run the real engine (`FORMGRID_REQUIRE_ENGINE=1` to fail instead of skip).
