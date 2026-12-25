package io.inspector.snapshot;

import io.inspector.snapshot.ThroughputBoard.ThroughputTile;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The rows of {@link SnapshotCountRepository#windowSums} as throughput tiles, with the semantics of
 * {@link ThroughputComparison}: the newest window is the current value even when partial; the reference is
 * the median of up to seven full previous windows, and absent while the newest window is still partial.
 */
public final class ThroughputWindows {

    /** Windows read per lane and width: the current one plus seven for the reference. */
    public static final int MAX_WINDOWS = 8;

    private record Window(long sum, long buckets) {}

    private final Map<String, Map<Integer, Window>> byLaneAndWidth = new HashMap<>();

    private ThroughputWindows() {}

    /** Each row is {@code (lane, width, window index with 0 = newest, sum, bucket count)}. */
    public static ThroughputWindows of(List<Object[]> rows) {
        ThroughputWindows windows = new ThroughputWindows();
        if (rows == null) {
            return windows;
        }
        for (Object[] row : rows) {
            windows.byLaneAndWidth
                    .computeIfAbsent(key(String.valueOf(row[0]), number(row[1]).intValue()), k -> new HashMap<>())
                    .put(
                            number(row[2]).intValue(),
                            new Window(
                                    number(row[3]).longValue(), number(row[4]).longValue()));
        }
        return windows;
    }

    public ThroughputTile tile(SnapshotLane lane, int width) {
        Map<Integer, Window> windows = byLaneAndWidth.getOrDefault(key(lane.name(), width), Map.of());
        Window current = windows.get(0);
        if (current == null) {
            return new ThroughputTile(null, null);
        }
        if (current.buckets() < width) {
            return new ThroughputTile(current.sum(), null);
        }
        List<Long> previous = new ArrayList<>();
        for (int index = 1; index < MAX_WINDOWS; index++) {
            Window window = windows.get(index);
            if (window != null && window.buckets() == width) {
                previous.add(window.sum());
            }
        }
        if (previous.isEmpty()) {
            return new ThroughputTile(current.sum(), null);
        }
        previous.sort(Long::compare);
        return new ThroughputTile(current.sum(), previous.get(previous.size() / 2));
    }

    private static String key(String lane, int width) {
        return lane + ':' + width;
    }

    private static Number number(Object value) {
        return (Number) value;
    }
}
