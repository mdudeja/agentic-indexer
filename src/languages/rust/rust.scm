; Rust. Imports (`use`, `mod x;`) are collected by the pack's `collectImports` hook.
; Earlier patterns win.

; ---------------------------------------------------------------------------------------------
; Definitions
; ---------------------------------------------------------------------------------------------

(impl_item
  body: (declaration_list
    (function_item name: (identifier) @name) @definition.method))

(trait_item
  body: (declaration_list
    [(function_item name: (identifier) @name)
     (function_signature_item name: (identifier) @name)] @definition.method))

(function_item name: (identifier) @name) @definition.function
(function_signature_item name: (identifier) @name) @definition.function

(struct_item name: (type_identifier) @name) @definition.struct
(enum_item name: (type_identifier) @name) @definition.enum
(union_item name: (type_identifier) @name) @definition.union
(trait_item name: (type_identifier) @name) @definition.trait
(type_item name: (type_identifier) @name) @definition.type
(const_item name: (identifier) @name) @definition.constant
(static_item name: (identifier) @name) @definition.constant
(mod_item name: (identifier) @name) @definition.module
(macro_definition name: (identifier) @name) @definition.macro

(field_declaration name: (field_identifier) @name) @definition.field
(enum_variant name: (identifier) @name) @definition.variant

; ---------------------------------------------------------------------------------------------
; References
; ---------------------------------------------------------------------------------------------

(call_expression function: (identifier) @name) @reference.call

(call_expression
  function: (field_expression
    value: (_) @qualifier
    field: (field_identifier) @name)) @reference.call

(call_expression
  function: (scoped_identifier
    path: (_) @qualifier
    name: (identifier) @name)) @reference.call

(macro_invocation macro: (identifier) @name) @reference.call

; std::env::var("X"), env::var_os("X"), env!("X")
(call_expression
  function: (scoped_identifier
    path: (_) @_path
    name: (identifier) @_var)
  arguments: (arguments . (string_literal (string_content) @name))
  (#match? @_path "(^|::)env$")
  (#any-of? @_var "var" "var_os")) @reference.env

(macro_invocation
  macro: (identifier) @_macro
  (token_tree (string_literal (string_content) @name))
  (#any-of? @_macro "env" "option_env")) @reference.env

(struct_expression name: (type_identifier) @name) @reference.new
(struct_expression
  name: (scoped_type_identifier path: (_) @qualifier name: (type_identifier) @name)) @reference.new

(impl_item trait: (type_identifier) @name) @reference.inherit
(impl_item
  trait: (scoped_type_identifier path: (_) @qualifier name: (type_identifier) @name)) @reference.inherit

(scoped_type_identifier
  path: (_) @qualifier
  name: (type_identifier) @name) @reference.type

(type_identifier) @name @reference.type

; module::value used as a value (kept when the first path segment is an import)
(scoped_identifier
  path: (_) @qualifier
  name: (identifier) @name) @reference.read

(identifier) @name @reference.read
