package io.inspector.security;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Public demo logins on the dev ({@code !oidc}) chain: the users named in {@code public-users}
 * sign in with {@code public-password}; every other ladder user keeps {@code dev-password}. Both
 * unset = one shared password, as before. Env: {@code INSPECTOR_SECURITY_PUBLICPASSWORD},
 * {@code INSPECTOR_SECURITY_PUBLICUSERS} (comma list). The rules are in {@link DevLogins}.
 *
 * @param publicPassword Password of the public demo users named in public-users, on the non-OIDC
 *     sign-in. Set it together with public-users; it must differ from dev-password, which must
 *     then be set too.
 * @param publicUsers Sign-in names that use public-password. Every other built-in user keeps dev-
 *     password.
 * @param publicLoginHint true makes the sign-in page name the public-users to everyone, before
 *     sign-in. It never shows a password. Off by default.
 */
@ConfigurationProperties(prefix = "inspector.security")
public record PublicLoginProperties(String publicPassword, List<String> publicUsers, boolean publicLoginHint) {}
