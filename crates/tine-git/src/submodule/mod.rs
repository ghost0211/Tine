pub mod discover;
pub mod ops;
pub mod parse;
pub mod path;
pub mod proxy_resolve;
pub mod types;

pub use discover::{
    ProxyLookupFn, get_submodule_detail, list_nested_submodules, list_submodules,
    preview_sync_urls, resolve_nested_workdir,
};
pub use ops::{
    SUBMODULE_NETWORK_TIMEOUT, add_submodule, batch_update_submodules, deinit_submodule,
    init_submodule, remove_submodule, sync_submodules, update_submodule,
};
pub use path::{
    display_submodule_url, is_disallowed_remote_helper, resolve_relative_url,
    resolve_safe_submodule_dir, safe_dot_relative_path, simplify_path_key, submodule_config_key,
    validate_submodule_add_url, validate_submodule_branch, validate_submodule_name,
    validate_submodule_path,
};
pub use proxy_resolve::{
    ExplicitProxyEntry, build_submodule_proxy_command_spec, resolve_submodule_proxy,
};
pub use types::*;
