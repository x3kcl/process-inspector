package io.inspector.security;

import io.swagger.v3.oas.annotations.Hidden;
import java.util.List;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /api/signin-hint} (#861): the names of the public demo users, for the sign-in form.
 * Open before sign-in ({@link SecurityConfig}), so it answers names only and never a password. It
 * is a 404 unless {@code public-login-hint} is on and {@code public-users} names someone, and on
 * the {@code oidc} chain, where those users do not exist.
 *
 * <p>{@code @Hidden}: the form asks before the typed client has a session, so this is not part of
 * the {@code /v3/api-docs} contract.
 */
@Hidden
@RestController
@Profile("!oidc")
public class SigninHintController {

    private final PublicLoginProperties publicLogins;

    public SigninHintController(PublicLoginProperties publicLogins) {
        this.publicLogins = publicLogins;
    }

    record SigninHint(List<String> users) {}

    @GetMapping("/api/signin-hint")
    ResponseEntity<SigninHint> hint() {
        List<String> users = publicLogins.publicUsers();
        if (!publicLogins.publicLoginHint() || users == null || users.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok(new SigninHint(users));
    }
}
