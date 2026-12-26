package io.inspector.views;

/** The pages a stored view can belong to (V33): the route whose URL query string it replays. */
public final class ViewPage {

    public static final String SEARCH = "search";
    public static final String JOBS = "jobs";

    /** For {@code @Pattern} on the request bodies. */
    public static final String PATTERN = SEARCH + "|" + JOBS;

    private ViewPage() {}

    /** A request without a page means the search page, the only one before V33. */
    public static String orSearch(String page) {
        return page == null ? SEARCH : page;
    }
}
