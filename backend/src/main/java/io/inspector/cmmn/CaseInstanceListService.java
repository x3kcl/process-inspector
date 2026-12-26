package io.inspector.cmmn;

import io.inspector.client.CmmnApiClient;
import io.inspector.dto.CaseInstanceList;
import io.inspector.registry.EngineRegistry;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Service;

/** Lists CMMN case instances across engines (#991). */
@Service
public class CaseInstanceListService {

    public CaseInstanceListService(EngineRegistry registry, CmmnApiClient flowable) {}

    /** What to list. A null text filter is not applied; {@code engineId} null means every engine. */
    public record Query(
            boolean ended,
            String caseDefinitionKey,
            String caseDefinitionId,
            String businessKey,
            String engineId,
            int size) {}

    public CaseInstanceList list(Query query, String cursor, Set<String> readableEngineIds) {
        return new CaseInstanceList(List.of(), List.of(), null);
    }
}
