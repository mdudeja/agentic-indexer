; TypeScript-only patterns, added after _shared/ecma.scm.

; ---------------------------------------------------------------------------------------------
; Definitions
; ---------------------------------------------------------------------------------------------

(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(enum_declaration name: (identifier) @name) @definition.enum
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(function_signature name: (identifier) @name) @definition.function

(internal_module name: [(identifier) (nested_identifier)] @name) @definition.module
(module name: [(identifier) (nested_identifier)] @name) @definition.module

; Members of interfaces and object-type aliases are API; members of anonymous type literals
; (inline parameter types) are not stored.
(interface_body
  (method_signature name: (property_identifier) @name) @definition.method)
(interface_body
  (property_signature name: (property_identifier) @name) @definition.property)
(type_alias_declaration
  value: (object_type
    (method_signature name: (property_identifier) @name) @definition.method))
(type_alias_declaration
  value: (object_type
    (property_signature name: (property_identifier) @name) @definition.property))
(abstract_method_signature name: (property_identifier) @name) @definition.method

(public_field_definition
  name: [(property_identifier) (private_property_identifier)] @name) @definition.field

(enum_body (property_identifier) @name @definition.member)
(enum_body (enum_assignment name: (property_identifier) @name) @definition.member)

; ---------------------------------------------------------------------------------------------
; Imports: import x = require('m')
; ---------------------------------------------------------------------------------------------

(import_statement
  (import_require_clause (identifier) @import.namespace source: (string) @import.source))

; ---------------------------------------------------------------------------------------------
; References
; ---------------------------------------------------------------------------------------------

(extends_clause value: (identifier) @name) @reference.inherit
(extends_clause
  value: (member_expression object: (_) @qualifier property: (property_identifier) @name)) @reference.inherit
(implements_clause (type_identifier) @name) @reference.inherit
(implements_clause
  (generic_type name: (type_identifier) @name)) @reference.inherit
(extends_type_clause (type_identifier) @name) @reference.inherit
(extends_type_clause
  (generic_type name: (type_identifier) @name)) @reference.inherit

(nested_type_identifier
  module: (_) @qualifier
  name: (type_identifier) @name) @reference.type

(type_identifier) @name @reference.type
