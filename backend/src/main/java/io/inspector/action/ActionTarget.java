package io.inspector.action;

import java.util.Map;

/**
 * Server-fresh restatement of the verb's target: the audit payload (old values
 * included), the tier-3 typed-token expectation, and the CAS current value.
 */
record ActionTarget(
        Map<String, Object> auditPayload,
        String confirmToken,
        String confirmTokenName,
        Object currentVariableValue,
        // #172/#184: the resolved definition key, when the target's own restatement carries
        // one for free — jobTarget/instanceTarget/taskTarget/taskAssignTarget/definitionTarget
        // all populate it (see each). variableTarget/executionTarget/cmmnJobTarget leave it
        // null (execution responses don't carry a definitionId; CMMN is a different scope
        // entirely) — extending those needs a genuinely EXTRA engine round-trip or a whole
        // new protection concept, scoped out of #184.
        String definitionKey) {
    ActionTarget(
            Map<String, Object> auditPayload,
            String confirmToken,
            String confirmTokenName,
            Object currentVariableValue) {
        this(auditPayload, confirmToken, confirmTokenName, currentVariableValue, null);
    }
}
