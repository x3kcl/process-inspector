package io.inspector.dto;

import java.util.List;

/**
 * One page of CMMN case instances across engines, newest start first (#991). {@code engines} holds
 * one entry per engine asked, whatever it answered. {@code nextCursor} is null when no engine that
 * answered has a further case within its depth cap.
 */
public record CaseInstanceList(List<CaseInstanceRow> rows, List<CaseInstanceEngine> engines, String nextCursor) {

    /** What one engine contributed. Only the rows of a {@link #READ} engine are in the list. */
    public enum CaseEngineOutcome {
        READ,
        /** Flowable older than 6.8, or an engine without the CMMN API. */
        NO_CMMN,
        /** Its rows contradict a filter, so it did not apply it: left out, never shown as filtered. */
        FILTER_IGNORED,
        FAILED
    }

    /**
     * {@code read}: cases of the engine's list read up to and including this page; {@code total}:
     * how many it has. Both 0 unless the outcome is {@code READ}. {@code error} only for {@code FAILED}.
     */
    public record CaseInstanceEngine(String engineId, CaseEngineOutcome outcome, int read, long total, String error) {}

    /** {@code state}: ACTIVE, COMPLETED or TERMINATED. Key and version are null when unresolved. */
    public record CaseInstanceRow(
            String engineId,
            String caseInstanceId,
            String businessKey,
            String state,
            String startTime,
            String endTime,
            String caseDefinitionId,
            String caseDefinitionKey,
            Integer caseDefinitionVersion) {}
}
