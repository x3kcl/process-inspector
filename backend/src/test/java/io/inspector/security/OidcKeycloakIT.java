package io.inspector.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtDecoders;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.MountableFile;

/**
 * Rung 4 (engine-harness), LOCAL-ONLY — the REAL {@code oidc} chain against a genuine Keycloak
 * issuer + a Testcontainers Postgres (like the other DB/container ITs, this is NOT in ci.yml's
 * itClass matrix; CI proves the resolver logic at rung 1 in {@link OidcGroupResolverTest}). A
 * stub can't exercise what matters here (IDP-SECURITY.md §4): that {@code application-oidc.yml}
 * parses and the chain boots against a live issuer, that discovery/JWKS/PKCE wire against a real
 * IdP, and that a real Keycloak {@code groups} claim is a JSON array flowing through the single
 * authoritative {@link OidcGroupResolver} — with issuer pinning rejecting a foreign issuer.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
@ActiveProfiles({"oidc", "it-oidc"})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class OidcKeycloakIT {

    private static final String REALM = "inspector";
    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    /** The image tag lives in one place Dependabot can see: the FROM line of keycloak/Dockerfile. */
    private static String keycloakImage() {
        try (InputStream in = OidcKeycloakIT.class.getResourceAsStream("/keycloak/Dockerfile")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8)
                    .lines()
                    .filter(line -> line.startsWith("FROM "))
                    .findFirst()
                    .orElseThrow(() -> new IllegalStateException("no FROM line in keycloak/Dockerfile"))
                    .substring("FROM ".length())
                    .trim();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    // 3 minutes: on a loaded nightly runner Keycloak was still in Infinispan init at the 60 s default.
    @SuppressWarnings("resource")
    private static final GenericContainer<?> KEYCLOAK = new GenericContainer<>(keycloakImage())
            .withExposedPorts(8080)
            .withEnv("KC_BOOTSTRAP_ADMIN_USERNAME", "admin")
            .withEnv("KC_BOOTSTRAP_ADMIN_PASSWORD", "admin")
            .withCopyFileToContainer(
                    MountableFile.forClasspathResource("keycloak/inspector-realm.json"),
                    "/opt/keycloak/data/import/inspector-realm.json")
            .withCommand("start-dev", "--import-realm")
            .waitingFor(Wait.forHttp("/realms/" + REALM + "/.well-known/openid-configuration")
                    .forStatusCode(200)
                    .withStartupTimeout(Duration.ofMinutes(3)));

    static {
        POSTGRES.start();
        KEYCLOAK.start();
    }

    private static String issuer() {
        return "http://" + KEYCLOAK.getHost() + ":" + KEYCLOAK.getMappedPort(8080) + "/realms/" + REALM;
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        // Satisfy application-oidc.yml's env placeholders with the live container values.
        registry.add("spring.security.oauth2.client.provider.oidc.issuer-uri", OidcKeycloakIT::issuer);
        registry.add("spring.security.oauth2.client.registration.oidc.client-id", () -> "inspector-bff");
        registry.add("spring.security.oauth2.client.registration.oidc.client-secret", () -> "test-secret");
        registry.add("inspector.security.oidc.issuer", OidcKeycloakIT::issuer);
        registry.add("INSPECTOR_BREAK_GLASS_PASSWORD", () -> "break-glass-secret"); // sealed-account env ref
    }

    @LocalServerPort
    int port;

    @Autowired
    ClientRegistrationRepository clientRegistrations;

    @Autowired
    MockMvc mockMvc;

    @Autowired
    OidcGroupResolver groupResolver;

    @Test
    void theClientRegistrationResolvesFromTheRealDiscoveryDocument() {
        ClientRegistration reg = clientRegistrations.findByRegistrationId("oidc");
        assertThat(reg).isNotNull();
        assertThat(reg.getProviderDetails().getIssuerUri()).isEqualTo(issuer());
        assertThat(reg.getScopes()).contains("openid", "profile", "groups");
    }

    @Test
    void anUnauthenticatedRequestStartsTheOauth2LoginRedirect() throws Exception {
        // The SPA-facing path (not /api, not permitted) hands off to oauth2Login.
        HttpResponse<String> resp = noFollow("/");
        assertThat(resp.statusCode()).isEqualTo(302);
        assertThat(resp.headers().firstValue("Location").orElse("")).contains("/oauth2/authorization/oidc");
    }

    @Test
    void theAuthorizationRequestCarriesPkce() throws Exception {
        // The handoff yields a 302 to Keycloak's authorize endpoint WITH a PKCE challenge
        // (confidential clients don't get PKCE unless it's wired — IDP-SECURITY.md §4).
        HttpResponse<String> resp = noFollow("/oauth2/authorization/oidc");
        assertThat(resp.statusCode()).isEqualTo(302);
        String location = resp.headers().firstValue("Location").orElse("");
        assertThat(location).startsWith(issuer() + "/protocol/openid-connect/auth");
        assertThat(location).contains("code_challenge=").contains("code_challenge_method=S256");
        // A normal login carries no max_age — no per-login MFA storm (S5).
        assertThat(location).doesNotContain("max_age");
    }

    @Test
    void theDangerousSetReauthForcesMaxAgeAndPromptLogin() throws Exception {
        // The SPA replays a dangerous verb by re-initiating login with the reauth marker; the resolver
        // then injects max_age (the freshness window) + prompt=login so the IdP forces a fresh
        // auth_time rather than silently returning the stale SSO session (S5, IDP-SECURITY.md §5).
        HttpResponse<String> resp = noFollow("/oauth2/authorization/oidc?reauth=true");
        assertThat(resp.statusCode()).isEqualTo(302);
        String location = resp.headers().firstValue("Location").orElse("");
        assertThat(location).startsWith(issuer() + "/protocol/openid-connect/auth");
        assertThat(location).contains("max_age=").contains("prompt=login");
        // PKCE MUST survive the reauth rewrite — the resolver copies the existing additionalParameters
        // (where the code_challenge lives) before adding max_age/prompt (Copilot S5a review).
        assertThat(location).contains("code_challenge=").contains("code_challenge_method=S256");
    }

    /** A GET that never follows redirects — so we assert the 302 the BFF itself emits. */
    private HttpResponse<String> noFollow(String path) throws Exception {
        // Accept: text/html so oauth2Login's browser entry point engages (a bare */* request
        // falls through to the /api 401 handler — the SPA navigations we model are HTML GETs).
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .header("Accept", "text/html")
                .GET()
                .build();
        return HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)
                .build()
                .send(request, BodyHandlers.ofString());
    }

    @Test
    void breakGlassSealedLoginOpensAnAdminSessionThatCannotAdministerAccess() throws Exception {
        // MockMvc's csrf() post-processor supplies a valid token cleanly (no cookie handshake).
        var login = mockMvc.perform(post("/break-glass")
                        .with(csrf())
                        .param("username", "break-glass")
                        .param("password", "break-glass-secret"))
                .andExpect(status().isFound()) // 302 to / via the success handler
                .andReturn();
        MockHttpSession session = (MockHttpSession) login.getRequest().getSession(false);
        assertThat(session).isNotNull();

        // The session is ADMIN-global with the break-glass flag — but NEVER ACCESS_ADMIN.
        mockMvc.perform(get("/api/me").session(session))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("\"breakGlass\":true")))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("\"accessAdmin\":false")));

        // Break-glass is ADMIN-global but never ACCESS_ADMIN (an IdP outage doesn't rewrite authority).
        mockMvc.perform(get("/api/admin/access").session(session)).andExpect(status().isForbidden());
    }

    @Test
    void theBreakGlassDoorIsReachableByAPlainBrowserAloneNeverMockMvcsCsrfBypass() throws Exception {
        // #94: the test above proves the login MECHANICS via .with(csrf()), which injects a valid
        // token directly and skips the real cookie handshake. This one drives exactly what a plain
        // browser with NO JavaScript would: GET the page, read the Set-Cookie header AND scrape the
        // hidden field's token out of the rendered HTML (never MockMvc's bypass), then POST exactly
        // that — proving #94's confirmed gap ("unreachable via any browser-native means, even by
        // someone who already knows the exact URL") is actually closed.
        var getResult = mockMvc.perform(get("/break-glass"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("text/html"))
                .andReturn();
        String html = getResult.getResponse().getContentAsString();
        assertThat(html)
                .contains("<form method=\"post\" action=\"/break-glass\">")
                .doesNotContain("<script");

        jakarta.servlet.http.Cookie xsrfCookie = getResult.getResponse().getCookie("XSRF-TOKEN");
        assertThat(xsrfCookie).isNotNull();

        java.util.regex.Matcher hiddenField = java.util.regex.Pattern.compile("name=\"_csrf\" value=\"([^\"]+)\"")
                .matcher(html);
        assertThat(hiddenField.find()).isTrue();
        String tokenFromForm = hiddenField.group(1);
        assertThat(tokenFromForm).isNotBlank();

        var login = mockMvc.perform(post("/break-glass")
                        .cookie(xsrfCookie)
                        .param("_csrf", tokenFromForm)
                        .param("username", "break-glass")
                        .param("password", "break-glass-secret"))
                .andExpect(status().isFound())
                .andReturn();
        MockHttpSession session = (MockHttpSession) login.getRequest().getSession(false);
        assertThat(session).isNotNull();
        mockMvc.perform(get("/api/me").session(session))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("\"breakGlass\":true")));
    }

    @Test
    void aRealKeycloakGroupsClaimIsAnArrayAndFlowsThroughTheResolver() throws Exception {
        Jwt idToken = passwordGrantIdToken("alice", "alice-pw");

        // A REAL IdP emits groups as a JSON array — the shape our resolver trusts.
        Map<String, Object> claims = idToken.getClaims();
        assertThat(claims.get("groups")).isInstanceOf(List.class);

        assertThat(groupResolver.resolveForLogin(claims, issuer(), idToken.getSubject()))
                .contains("flowable-admins", "orders-l1");

        // Issuer pinning: the very same claims presented as if from a foreign tenant → zero groups.
        assertThat(groupResolver.resolveForCheck(claims, "https://login.microsoftonline.com/evil/v2.0", "alice"))
                .isEmpty();
    }

    @Test
    void aRealBrowserLoginYieldsAnAuthTimeVisibleAtApiMe() throws Exception {
        // The empirical assumption behind issue #95's freshness mechanism (SessionFreshness,
        // DangerousActionReauthGate, ReauthConformantOidcUserService): a real IdP actually emits
        // auth_time on the id token from a real interactive login, not just in spec prose. Proven
        // end-to-end through the BFF's own oauth2Login pipeline — NOT the direct-access (password)
        // grant: empirically, Keycloak's ROPC/direct-grant flow never sets the AUTH_TIME user-session
        // note at all (confirmed by probing a live instance), so it can't stand in for a browser login
        // here the way it does for the groups-claim test above.
        var cookies = new java.net.CookieManager();
        HttpClient client = HttpClient.newBuilder()
                .cookieHandler(cookies)
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();

        HttpResponse<String> start = client.send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/oauth2/authorization/oidc"))
                        .header("Accept", "text/html")
                        .GET()
                        .build(),
                BodyHandlers.ofString());
        String authorizeUrl = start.headers().firstValue("Location").orElseThrow();

        HttpResponse<String> loginPage = client.send(
                HttpRequest.newBuilder(URI.create(authorizeUrl)).GET().build(), BodyHandlers.ofString());
        assertThat(loginPage.statusCode())
                .as(
                        "authorize GET %s -> %s %s",
                        authorizeUrl,
                        loginPage.statusCode(),
                        loginPage.headers().firstValue("Location"))
                .isEqualTo(200);
        String formAction = extractFormAction(loginPage.body());

        // Keycloak 26 marks its login cookies Secure even over plain http. A browser still sends them to
        // localhost (a secure context); java.net.CookieManager does not, so replay them by hand.
        String keycloakCookies = loginPage.headers().allValues("set-cookie").stream()
                .map(cookie -> cookie.substring(0, cookie.indexOf(';')))
                .collect(java.util.stream.Collectors.joining("; "));

        HttpResponse<String> loginResult = client.send(
                HttpRequest.newBuilder(URI.create(formAction))
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .header("Cookie", keycloakCookies)
                        .POST(BodyPublishers.ofString("username=alice&password=alice-pw"))
                        .build(),
                BodyHandlers.ofString());
        String callbackUrl = loginResult.headers().firstValue("Location").orElseThrow();

        HttpResponse<String> callback = client.send(
                HttpRequest.newBuilder(URI.create(callbackUrl)).GET().build(), BodyHandlers.ofString());
        assertThat(callback.statusCode())
                .as("BFF callback: %s", callback.body())
                .isEqualTo(302);

        HttpResponse<String> me = client.send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/me"))
                        .GET()
                        .build(),
                BodyHandlers.ofString());
        assertThat(me.statusCode()).isEqualTo(200);
        // MeDto.reauth.freshUntil is derived from OidcUser#getAuthenticatedAt() — non-null here proves
        // auth_time flowed all the way from Keycloak's token response into the session principal.
        assertThat(me.body()).doesNotContain("\"freshUntil\":null");
    }

    private static String extractFormAction(String html) {
        java.util.regex.Matcher m =
                java.util.regex.Pattern.compile("action=\"([^\"]+)\"").matcher(html);
        if (!m.find()) {
            throw new IllegalStateException("Keycloak login page had no form action: " + html);
        }
        return m.group(1).replace("&amp;", "&");
    }

    /** Direct-access (password) grant → a real id token, decoded + validated against the live issuer. */
    private Jwt passwordGrantIdToken(String user, String password) throws Exception {
        // groups is a DEFAULT client scope in the realm, so it's emitted without an explicit request.
        String form = "grant_type=password&client_id=inspector-bff&client_secret=test-secret" + "&username=" + user
                + "&password=" + password + "&scope=openid";
        HttpRequest request = HttpRequest.newBuilder(URI.create(issuer() + "/protocol/openid-connect/token"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(BodyPublishers.ofString(form))
                .build();
        HttpResponse<String> resp = HttpClient.newHttpClient().send(request, BodyHandlers.ofString());
        assertThat(resp.statusCode()).as("token endpoint: %s", resp.body()).isEqualTo(200);
        JsonNode json = new ObjectMapper().readTree(resp.body());
        String idToken = json.get("id_token").asText();
        // Building the decoder from the issuer location proves discovery + JWKS + issuer validation
        // all wire against the real IdP (a token with a mismatched iss would be rejected here).
        JwtDecoder decoder = JwtDecoders.fromIssuerLocation(issuer());
        return decoder.decode(idToken);
    }
}
