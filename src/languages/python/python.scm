; Python. Earlier patterns win when two capture the same name.

; ---------------------------------------------------------------------------------------------
; Definitions
; ---------------------------------------------------------------------------------------------

; Methods (plain and decorated) before plain functions, so they get the `method` kind.
(class_definition
  body: (block
    (function_definition name: (identifier) @name) @definition.method))

(class_definition
  body: (block
    (decorated_definition
      definition: (function_definition name: (identifier) @name) @definition.method)))

(function_definition name: (identifier) @name) @definition.function
(class_definition name: (identifier) @name) @definition.class

; Module-level assignments and class attributes; other assignments are locals.
(module
  (expression_statement
    (assignment left: (identifier) @name) @definition.variable))

(class_definition
  body: (block
    (expression_statement
      (assignment left: (identifier) @name) @definition.field)))

; ---------------------------------------------------------------------------------------------
; Imports
; ---------------------------------------------------------------------------------------------

(import_statement
  name: (dotted_name) @import.source @import.namespace)

(import_statement
  name: (aliased_import
    name: (dotted_name) @import.source
    alias: (identifier) @import.namespace))

(import_from_statement
  module_name: (_) @import.source
  name: (dotted_name) @import.name)

(import_from_statement
  module_name: (_) @import.source
  name: (aliased_import
    name: (dotted_name) @import.name
    alias: (identifier) @import.alias))

(import_from_statement
  module_name: (_) @import.source
  (wildcard_import) @import.wildcard)

; ---------------------------------------------------------------------------------------------
; References
; ---------------------------------------------------------------------------------------------

(call function: (identifier) @name) @reference.call

(call
  function: (attribute
    object: (_) @qualifier
    attribute: (identifier) @name)) @reference.call

(class_definition
  superclasses: (argument_list (identifier) @name)) @reference.inherit

(class_definition
  superclasses: (argument_list
    (attribute object: (_) @qualifier attribute: (identifier) @name))) @reference.inherit

(raise_statement (call function: (identifier) @name)) @reference.throw
(raise_statement (identifier) @name) @reference.throw

; os.environ["X"], os.environ.get("X"), os.getenv("X")
(subscript
  value: (attribute
    object: (identifier) @_os
    attribute: (identifier) @_environ)
  subscript: (string (string_content) @name)
  (#eq? @_os "os")
  (#eq? @_environ "environ")) @reference.env

(call
  function: (attribute
    object: (attribute
      object: (identifier) @_os
      attribute: (identifier) @_environ)
    attribute: (identifier) @_get)
  arguments: (argument_list . (string (string_content) @name))
  (#eq? @_os "os")
  (#eq? @_environ "environ")
  (#eq? @_get "get")) @reference.env

(call
  function: (attribute
    object: (identifier) @_os
    attribute: (identifier) @_getenv)
  arguments: (argument_list . (string (string_content) @name))
  (#eq? @_os "os")
  (#eq? @_getenv "getenv")) @reference.env

; Type annotations
(type (identifier) @name) @reference.type
(type (generic_type (identifier) @name)) @reference.type
(type (attribute object: (_) @qualifier attribute: (identifier) @name)) @reference.type

; module.attr used as a value (kept when `module` is an import)
(attribute
  object: (identifier) @qualifier
  attribute: (identifier) @name) @reference.read

; Value uses (kept when the file binds the name)
(identifier) @name @reference.read
