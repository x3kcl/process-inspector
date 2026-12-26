package io.inspector.api;

import io.inspector.cmmn.CaseInstanceListService;
import io.inspector.cmmn.CaseInstanceListService.Query;
import io.inspector.dto.CaseInstanceList;
import io.inspector.security.ReadScopeGate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Cross-engine list of CMMN case instances (#991), the way to a case without knowing its id.
 * Read-only. Under read-scope enforcement (R-SAFE-17) the fan-out covers only the engines the caller
 * may read, narrowed silently like the jobs explorer.
 */
@RestController
@RequestMapping("/api/cases")
public class CaseInstanceListController {

    private static final int MAX_PAGE = 50;

    private final CaseInstanceListService cases;
    private final ReadScopeGate readScope;

    public CaseInstanceListController(CaseInstanceListService cases, ReadScopeGate readScope) {
        this.cases = cases;
        this.readScope = readScope;
    }

    @GetMapping
    @PreAuthorize("@rbac.atLeast(authentication, 'VIEWER')")
    public CaseInstanceList listCases(
            @RequestParam(defaultValue = "running") String state,
            @RequestParam(required = false) String caseDefinitionKey,
            @RequestParam(required = false) String caseDefinitionId,
            @RequestParam(required = false) String businessKey,
            @RequestParam(required = false) String engineId,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String cursor,
            Authentication auth) {
        boolean ended =
                switch (state) {
                    case "running" -> false;
                    case "ended" -> true;
                    default -> throw new IllegalArgumentException("state must be running or ended");
                };
        Query query = new Query(
                ended,
                trimToNull(caseDefinitionKey),
                trimToNull(caseDefinitionId),
                trimToNull(businessKey),
                trimToNull(engineId),
                Math.min(Math.max(size, 1), MAX_PAGE));
        return cases.list(query, cursor, readScope.readableEngineIds(auth));
    }

    private static String trimToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
