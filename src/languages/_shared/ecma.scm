; Patterns shared by JavaScript and TypeScript. Every node type used here exists in both
; grammars; grammar-specific patterns live in javascript/javascript.scm and
; typescript/typescript.scm. Earlier patterns win when two capture the same name.

; ---------------------------------------------------------------------------------------------
; Definitions
; ---------------------------------------------------------------------------------------------

(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function

(class_declaration name: (_) @name) @definition.class
(class name: (_) @name) @definition.class

(method_definition
  name: [(property_identifier) (private_property_identifier) (computed_property_name)] @name) @definition.method

; const f = () => {}, const f = function () {}
(variable_declarator
  name: (identifier) @name
  value: [(arrow_function) (function_expression) (generator_function)]) @definition.function

; const C = class {}
(variable_declarator
  name: (identifier) @name
  value: (class)) @definition.class

; Variables. `x = require('m')` declarations are imports (see below), not symbols.
(lexical_declaration
  "const"
  (variable_declarator name: (identifier) @name value: (_)? @_value) @definition.constant
  (#not-match? @_value "^require\\("))

(lexical_declaration
  "let"
  (variable_declarator name: (identifier) @name value: (_)? @_value) @definition.variable
  (#not-match? @_value "^require\\("))

(variable_declaration
  (variable_declarator name: (identifier) @name value: (_)? @_value) @definition.variable
  (#not-match? @_value "^require\\("))

; const { a, b: c } = x / const [a, b] = x
(lexical_declaration
  (variable_declarator
    name: (object_pattern
      [(shorthand_property_identifier_pattern) @name
       (pair_pattern value: (identifier) @name)])
    value: (_) @_value) @definition.constant
  (#not-match? @_value "^require\\("))

(lexical_declaration
  (variable_declarator
    name: (array_pattern (identifier) @name)) @definition.constant)

; CommonJS: exports.foo = function () {}, module.exports.foo = () => {}
(assignment_expression
  left: (member_expression
    object: [(identifier) @_exports
             (member_expression object: (identifier) @_module property: (property_identifier) @_exports)]
    property: (property_identifier) @name)
  right: [(arrow_function) (function_expression)]
  (#eq? @_exports "exports")) @definition.function

; ---------------------------------------------------------------------------------------------
; Exports without a source: export { a, b as c }, export default a
; ---------------------------------------------------------------------------------------------

(export_statement
  !source
  (export_clause (export_specifier name: (identifier) @export.name)))

(export_statement
  value: (identifier) @export.name)

; ---------------------------------------------------------------------------------------------
; Imports
; ---------------------------------------------------------------------------------------------

(import_statement
  (import_clause (identifier) @import.default)
  source: (string) @import.source)

(import_statement
  (import_clause (namespace_import (identifier) @import.namespace))
  source: (string) @import.source)

(import_statement
  (import_clause
    (named_imports
      (import_specifier name: (identifier) @import.name alias: (identifier) @import.alias)))
  source: (string) @import.source)

(import_statement
  (import_clause
    (named_imports
      (import_specifier name: (identifier) @import.name !alias)))
  source: (string) @import.source)

; import './side-effect' (bindings above replace this row for the same statement)
(import_statement source: (string) @import.source)

; const x = require('m'), const { a, b } = require('m')
(variable_declarator
  name: (identifier) @import.namespace
  value: (call_expression
    function: (identifier) @_require
    arguments: (arguments . (string) @import.source))
  (#eq? @_require "require"))

(variable_declarator
  name: (object_pattern (shorthand_property_identifier_pattern) @import.name)
  value: (call_expression
    function: (identifier) @_require
    arguments: (arguments . (string) @import.source))
  (#eq? @_require "require"))

(variable_declarator
  name: (object_pattern
    (pair_pattern key: (property_identifier) @import.name value: (identifier) @import.alias))
  value: (call_expression
    function: (identifier) @_require
    arguments: (arguments . (string) @import.source))
  (#eq? @_require "require"))

; import('m')
(call_expression
  function: (import)
  arguments: (arguments . (string) @import.source))

; ---------------------------------------------------------------------------------------------
; Re-exports
; ---------------------------------------------------------------------------------------------

(export_statement
  (export_clause
    (export_specifier name: (identifier) @reexport.name alias: (identifier) @reexport.alias))
  source: (string) @reexport.source)

(export_statement
  (export_clause
    (export_specifier name: (identifier) @reexport.name !alias))
  source: (string) @reexport.source)

(export_statement
  (namespace_export (identifier) @reexport.namespace)
  source: (string) @reexport.source)

(export_statement
  "*"
  source: (string) @reexport.source)

; ---------------------------------------------------------------------------------------------
; References
; ---------------------------------------------------------------------------------------------

(call_expression function: (identifier) @name) @reference.call

(call_expression
  function: (member_expression
    object: (_) @qualifier
    property: [(property_identifier) (private_property_identifier)] @name)) @reference.call

(new_expression constructor: (identifier) @name) @reference.new

(new_expression
  constructor: (member_expression object: (_) @qualifier property: (property_identifier) @name)) @reference.new

(throw_statement (new_expression constructor: (identifier) @name)) @reference.throw

; process.env.X, Bun.env.X
(member_expression
  object: (member_expression
    object: (identifier) @_runtime
    property: (property_identifier) @_env)
  property: (property_identifier) @name
  (#any-of? @_runtime "process" "Bun")
  (#eq? @_env "env")) @reference.env

; import.meta.env.X
(member_expression
  object: (member_expression
    object: (meta_property)
    property: (property_identifier) @_env)
  property: (property_identifier) @name
  (#eq? @_env "env")) @reference.env

; ns.member used as a value (kept when `ns` is an import)
(member_expression
  object: (identifier) @qualifier
  property: (property_identifier) @name) @reference.read

; Value uses: callbacks, arguments, JSX props, re-assignments (kept when the file binds the name)
(identifier) @name @reference.read
(shorthand_property_identifier) @name @reference.read
