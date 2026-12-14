; Go. Imports are collected by the pack's `collectImports` hook. Earlier patterns win.

; ---------------------------------------------------------------------------------------------
; Definitions
; ---------------------------------------------------------------------------------------------

(function_declaration name: (identifier) @name) @definition.function
(method_declaration name: (field_identifier) @name) @definition.method

(type_spec name: (type_identifier) @name type: (struct_type)) @definition.struct
(type_spec name: (type_identifier) @name type: (interface_type)) @definition.interface
(type_spec name: (type_identifier) @name) @definition.type
(type_alias name: (type_identifier) @name) @definition.type

(field_declaration name: (field_identifier) @name) @definition.field
(method_elem name: (field_identifier) @name) @definition.method

(const_spec name: (identifier) @name) @definition.constant
(var_spec name: (identifier) @name) @definition.variable

; ---------------------------------------------------------------------------------------------
; Local bindings: bare reads of these names inside the function are locals, not package-level
; names (see `freeReadScopes`). Top-level var/const specs have no enclosing function: ignored.
; ---------------------------------------------------------------------------------------------

(parameter_declaration name: (identifier) @local.name)
(variadic_parameter_declaration name: (identifier) @local.name)
(short_var_declaration left: (expression_list (identifier) @local.name))
(range_clause left: (expression_list (identifier) @local.name))
(type_switch_statement alias: (expression_list (identifier) @local.name))
(receive_statement left: (expression_list (identifier) @local.name))
(var_spec name: (identifier) @local.name)
(const_spec name: (identifier) @local.name)

; ---------------------------------------------------------------------------------------------
; References
; ---------------------------------------------------------------------------------------------

(call_expression function: (identifier) @name) @reference.call

(call_expression
  function: (selector_expression
    operand: (_) @qualifier
    field: (field_identifier) @name)) @reference.call

; os.Getenv("X"), os.LookupEnv("X")
(call_expression
  function: (selector_expression
    operand: (identifier) @_os
    field: (field_identifier) @_getenv)
  arguments: (argument_list . (interpreted_string_literal) @name)
  (#eq? @_os "os")
  (#any-of? @_getenv "Getenv" "LookupEnv")) @reference.env

(composite_literal type: (type_identifier) @name) @reference.new
(composite_literal
  type: (qualified_type package: (package_identifier) @qualifier name: (type_identifier) @name)) @reference.new

; Embedded types in structs and interfaces
(field_declaration_list
  (field_declaration . type: (type_identifier) @name .)) @reference.inherit

(qualified_type
  package: (package_identifier) @qualifier
  name: (type_identifier) @name) @reference.type

(type_identifier) @name @reference.type

; pkg.Value, x.Field, a.b.Method used as values (kept when the root is an import, or the
; member is capitalised: see `keepRead`)
(selector_expression
  operand: (_) @qualifier
  field: (field_identifier) @name) @reference.read

(identifier) @name @reference.read
