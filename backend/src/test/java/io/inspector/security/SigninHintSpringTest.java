package io.inspector.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.inspector.support.NoDbTestSupport;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * P-19b (#861), rung 3: {@code GET /api/signin-hint} is the one API path open before sign-in. It names
 * the public demo users when the operator asks for it, never a password, and is a 404 otherwise.
 */
@SpringBootTest
@ActiveProfiles("test")
@Import(NoDbTestSupport.class)
@AutoConfigureMockMvc
class SigninHintSpringTest {

    @Autowired
    MockMvc mvc;

    private MockHttpServletResponse anonymousGet(String path) throws Exception {
        return mvc.perform(get(path)).andReturn().getResponse();
    }

    @Nested
    @TestPropertySource(
            properties = {
                "inspector.security.dev-password=private-pw-1",
                "inspector.security.public-password=public-pw-1",
                "inspector.security.public-users=viewer,responder",
                "inspector.security.public-login-hint=true"
            })
    class SwitchedOn {

        @Test
        void namesThePublicUsersAndNothingElse() throws Exception {
            MockHttpServletResponse hint = anonymousGet("/api/signin-hint");
            assertThat(hint.getStatus()).isEqualTo(200);
            // The exact body: no field for a password, neither the private nor the public one.
            assertThat(hint.getContentAsString()).isEqualTo("{\"users\":[\"viewer\",\"responder\"]}");
        }

        @Test
        void opensNoOtherPath() throws Exception {
            assertThat(anonymousGet("/api/signin-hint").getStatus()).isEqualTo(200);
            assertThat(anonymousGet("/api/signin-hint/x").getStatus()).isEqualTo(401);
            assertThat(anonymousGet("/api/me").getStatus()).isEqualTo(401);
        }
    }

    @Nested
    @TestPropertySource(
            properties = {
                "inspector.security.dev-password=private-pw-1",
                "inspector.security.public-password=public-pw-1",
                "inspector.security.public-users=viewer,responder"
            })
    class PublicUsersWithoutTheSwitch {

        @Test
        void isNotFound() throws Exception {
            MockHttpServletResponse hint = anonymousGet("/api/signin-hint");
            assertThat(hint.getStatus()).isEqualTo(404);
            assertThat(hint.getContentAsString()).isEmpty();
        }
    }

    @Nested
    @TestPropertySource(properties = "inspector.security.public-login-hint=true")
    class TheSwitchWithoutPublicUsers {

        @Test
        void isNotFound() throws Exception {
            assertThat(anonymousGet("/api/signin-hint").getStatus()).isEqualTo(404);
        }
    }
}
