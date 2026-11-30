package com.termux.app;

import android.app.Application;
import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

import com.termux.BuildConfig;
import com.termux.shared.errors.Error;
import com.termux.shared.logger.Logger;
import com.termux.shared.termux.TermuxBootstrap;
import com.termux.shared.termux.TermuxConstants;
import com.termux.shared.termux.crash.TermuxCrashUtils;
import com.termux.shared.termux.file.TermuxFileUtils;
import com.termux.shared.termux.settings.preferences.TermuxAppSharedPreferences;
import com.termux.shared.termux.settings.properties.TermuxAppSharedProperties;
import com.termux.shared.termux.shell.command.environment.TermuxShellEnvironment;
import com.termux.shared.termux.shell.am.TermuxAmSocketServer;
import com.termux.shared.termux.shell.TermuxShellManager;
import com.termux.shared.termux.theme.TermuxThemeUtils;

public class TermuxApplication extends Application {

    private static final String LOG_TAG = "TermuxApplication";

    public void onCreate() {
        super.onCreate();

        Context context = getApplicationContext();

        // Set crash handler for the app
        TermuxCrashUtils.setDefaultCrashHandler(this);

        // Set log config for the app
        setLogConfig(context);

        Logger.logDebug("Starting Application");

        // Set TermuxBootstrap.TERMUX_APP_PACKAGE_MANAGER and TermuxBootstrap.TERMUX_APP_PACKAGE_VARIANT
        TermuxBootstrap.setTermuxPackageManagerAndVariant(BuildConfig.TERMUX_PACKAGE_VARIANT);

        // Init app wide SharedProperties loaded from termux.properties
        TermuxAppSharedProperties properties = TermuxAppSharedProperties.init(context);

        // Init app wide shell manager
        TermuxShellManager shellManager = TermuxShellManager.init(context);

        // Set NightMode.APP_NIGHT_MODE
        TermuxThemeUtils.setAppNightMode(properties.getNightMode());

        // Check and create termux files directory. If failed to access it like in case of secondary
        // user or external sd card installation, then don't run files directory related code
        Error error = TermuxFileUtils.isTermuxFilesDirectoryAccessible(this, true, true);
        boolean isTermuxFilesDirectoryAccessible = error == null;
        if (isTermuxFilesDirectoryAccessible) {
            Logger.logInfo(LOG_TAG, "ARIAN TERMINAL files directory is accessible");
            installArianShellDefaults();

            error = TermuxFileUtils.isAppsTermuxAppDirectoryAccessible(true, true);
            if (error != null) {
                Logger.logErrorExtended(LOG_TAG, "Create apps/termux-app directory failed\n" + error);
                return;
            }

            // Setup termux-am-socket server
            TermuxAmSocketServer.setupTermuxAmSocketServer(context);
        } else {
            Logger.logErrorExtended(LOG_TAG, "Termux files directory is not accessible\n" + error);
        }

        // Init TermuxShellEnvironment constants and caches after everything has been setup including termux-am-socket server
        TermuxShellEnvironment.init(this);

        if (isTermuxFilesDirectoryAccessible) {
            TermuxShellEnvironment.writeEnvironmentToFile(this);
        }
    }


    /** Create ARIAN's first-run shell profile only when the user has not created one. */
    private static void installArianShellDefaults() {
        File home = TermuxConstants.TERMUX_HOME_DIR;
        if (!home.exists() && !home.mkdirs()) return;

        File bashrc = new File(home, ".bashrc");
        if (!bashrc.exists()) {
            String profile =
                "# ARIAN TERMINAL defaults. This file is created once and is never overwritten.\n" +
                "printf '\\033[1;32m'\n" +
                "printf '    _    ____  ___    _    _   _\\n'\n" +
                "printf '   / \\  |  _ \\|_ _|  / \\  | \\ | |\\n'\n" +
                "printf '  / _ \\ | |_) | | | / _ \\ |  \\| |\\n'\n" +
                "printf ' / ___ \\|  _ <  | |/ ___ \\| |\\  |\\n'\n" +
                "printf '/_/   \\_\\_\\_\\|___/_/   \\_\\|\\_\\|\\n'\n" +
                "printf '        ARIAN TERMINAL\\n'\n" +
                "printf '\\033[0m'\n" +
                "export ARIAN_VERSION='1.0.0'\n" +
                "export PS1='\\[\\e[1;32m\\]arian@android\\[\\e[0m\\]:\\[\\e[1;32m\\]\\w\\[\\e[0m\\]\\$ '\n" +
                "export ARIAN_CLI_DIR=\"$HOME/.arian-cli-tools\"\n" +
                "if [ -d \"$ARIAN_CLI_DIR/node_modules/.bin\" ]; then export PATH=\"$ARIAN_CLI_DIR/node_modules/.bin:$PATH\"; fi\n" +
                "alias c='clear'\n" +
                "alias cls='clear'\n" +
                "alias arian-clear='clear'\n" +
                "err() { printf '\\033[1;31mERROR: %s\\033[0m\\n' \"$*\" >&2; }\n" +
                "command_not_found_handle() { printf '\\033[1;31mcommand not found: %s\\033[0m\\n' \"$1\" >&2; return 127; }\n" +
                "arian_setup_ai_clis() {\n" +
                "  if ! command -v npm >/dev/null 2>&1; then\n" +
                "    printf '\\033[1;32mInstalling nodejs for Codex & Claude Code CLI...\\033[0m\\n'\n" +
                "    pkg install -y nodejs || return 1\n" +
                "  fi\n" +
                "  mkdir -p \"$ARIAN_CLI_DIR\"\n" +
                "  npm install --prefix \"$ARIAN_CLI_DIR\" --no-audit --no-fund @openai/codex @anthropic-ai/claude-code\n" +
                "  export PATH=\"$ARIAN_CLI_DIR/node_modules/.bin:$PATH\"\n" +
                "  printf '\\033[1;32mReady! Run \"codex login\" or \"claude\" to sign in and start.\\033[0m\\n'\n" +
                "}\n" +
                "codex() { if [ ! -x \"$ARIAN_CLI_DIR/node_modules/.bin/codex\" ]; then arian_setup_ai_clis || return 1; fi; \"$ARIAN_CLI_DIR/node_modules/.bin/codex\" \"$@\"; }\n" +
                "claude() { if [ ! -x \"$ARIAN_CLI_DIR/node_modules/.bin/claude\" ]; then arian_setup_ai_clis || return 1; fi; \"$ARIAN_CLI_DIR/node_modules/.bin/claude\" \"$@\"; }\n" +
                "arian_help() { printf '\\033[1;32mARIAN TERMINAL shortcuts\\033[0m\\n  c / cls / arian-clear  Clear terminal\\n  arian-info             Show application and environment info\\n  arian-version          Show application version\\n  arian-banner           Show the ARIAN banner\\n  codex / codex login    Auto-install & sign in to OpenAI Codex CLI\\n  claude                 Auto-install & sign in to Claude Code CLI\\n  err TEXT               Print a red error message\\n  pkg search             Search packages\\n  pkg install            Install a package\\n  pkg upgrade            Update packages\\n'; }\n" +
                "arian_banner() { printf '\\033[1;32m  > ARIAN TERMINAL v1.0.0\\n  Linux on Android | Fast | Local-first\\n\\033[0m'; }\n" +
                "arian_version() { printf '\\033[1;32mARIAN TERMINAL v%s (Android Termux Engine)\\033[0m\\n' \"$ARIAN_VERSION\"; }\n" +
                "arian_info() { printf '\\033[1;32mARIAN TERMINAL v%s\\033[0m\\n  Arch: %s\\n  Shell: %s\\n  Home: %s\\n  Prefix: %s\\n' \"$ARIAN_VERSION\" \"$(uname -m)\" \"$SHELL\" \"$HOME\" \"${PREFIX:-/data/data/com.termux/files/usr}\"; }\n" +
                "alias arian-help=arian_help\n" +
                "alias arian-banner=arian_banner\n" +
                "alias arian-version=arian_version\n" +
                "alias arian-info=arian_info\n" +
                "alias arian-setup-ai-clis=arian_setup_ai_clis\n";
            try {
                FileOutputStream stream = new FileOutputStream(bashrc);
                try {
                    stream.write(profile.getBytes(StandardCharsets.UTF_8));
                } finally {
                    stream.close();
                }
            } catch (IOException e) {
                Logger.logErrorExtended(LOG_TAG, "Could not create ARIAN shell profile: " + e.getMessage());
            }
        }

        File bashProfile = new File(home, ".bash_profile");
        if (!bashProfile.exists()) {
            String loginProfile = "# ARIAN TERMINAL login profile\n[ -f ~/.bashrc ] && . ~/.bashrc\n";
            try {
                FileOutputStream stream = new FileOutputStream(bashProfile);
                try {
                    stream.write(loginProfile.getBytes(StandardCharsets.UTF_8));
                } finally {
                    stream.close();
                }
            } catch (IOException e) {
                Logger.logErrorExtended(LOG_TAG, "Could not create ARIAN login profile: " + e.getMessage());
            }
        }
    }

    public static void setLogConfig(Context context) {
        Logger.setDefaultLogTag(TermuxConstants.TERMUX_APP_NAME);

        // Load the log level from shared preferences and set it to the {@link Logger.CURRENT_LOG_LEVEL}
        TermuxAppSharedPreferences preferences = TermuxAppSharedPreferences.build(context);
        if (preferences == null) return;
        preferences.setLogLevel(null, preferences.getLogLevel());
    }

}
