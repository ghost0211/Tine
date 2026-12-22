#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if tine_git::rebase::helper::is_helper_invocation() {
        std::process::exit(tine_git::rebase::helper::run_editor_helper_from_env());
    }
    tine_lib::run();
}
