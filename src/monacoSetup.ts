type MonacoInstance = {
  editor?: {
    defineTheme?: (name: string, themeData: Record<string, unknown>) => void;
  };
  languages?: {
    setMonarchTokensProvider?: (languageId: string, languageDef: Record<string, unknown>) => void;
  };
};

export const MONACO_THEME_NAME = 'polycompile-dark';

const C_KEYWORDS = [
  'auto', 'break', 'case', 'const', 'continue', 'default', 'do', 'else', 'enum',
  'extern', 'for', 'goto', 'if', 'inline', 'register', 'restrict', 'return',
  'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'void', 'volatile',
  'while', 'true', 'false', 'NULL', '_Alignas', '_Alignof', '_Atomic', '_Generic',
  '_Noreturn', '_Static_assert', '_Thread_local',
];

const C_TYPES = [
  'bool', '_Bool', 'char', 'double', 'float', 'int', 'long', 'short', 'signed',
  'unsigned', 'size_t', 'ssize_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t',
  'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'FILE',
];

const CPP_KEYWORDS = [
  ...C_KEYWORDS,
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'bitand', 'bitor', 'catch', 'class',
  'compl', 'concept', 'consteval', 'constexpr', 'constinit', 'const_cast', 'co_await',
  'co_return', 'co_yield', 'decltype', 'delete', 'dynamic_cast', 'explicit', 'export',
  'final', 'friend', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq',
  'nullptr', 'operator', 'or', 'or_eq', 'override', 'private', 'protected', 'public',
  'reinterpret_cast', 'requires', 'static_assert', 'static_cast', 'template', 'this',
  'thread_local', 'throw', 'try', 'typeid', 'typename', 'using', 'virtual', 'xor', 'xor_eq',
];

const CPP_TYPES = [
  ...C_TYPES,
  'auto', 'wchar_t', 'char8_t', 'char16_t', 'char32_t', 'std', 'string', 'wstring',
  'string_view', 'vector', 'array', 'deque', 'list', 'forward_list', 'set', 'multiset',
  'unordered_set', 'map', 'multimap', 'unordered_map', 'stack', 'queue', 'priority_queue',
  'pair', 'tuple', 'bitset', 'optional', 'variant', 'any', 'shared_ptr', 'unique_ptr',
  'weak_ptr', 'ifstream', 'ofstream', 'fstream', 'stringstream', 'istringstream', 'ostringstream',
];

const JAVA_DIRECTIVES = ['import', 'package'];

const JAVA_KEYWORDS = [
  'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'default', 'do', 'else', 'enum', 'extends', 'final', 'finally', 'for', 'goto',
  'if', 'implements', 'instanceof', 'interface', 'native', 'new',
  'permits', 'private', 'protected', 'public', 'record', 'return', 'sealed', 'static',
  'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient',
  'try', 'void', 'volatile', 'while', 'yield', 'true', 'false', 'null',
];

const JAVA_TYPES = [
  'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'var',
  'String', 'Object', 'Integer', 'Long', 'Double', 'Float', 'Boolean', 'Character',
  'Byte', 'Short', 'Number', 'Math', 'System', 'Arrays', 'Collections', 'Objects',
  'StringBuilder', 'StringBuffer', 'Scanner', 'BufferedReader', 'BufferedWriter',
  'PrintWriter', 'StringTokenizer', 'List', 'ArrayList', 'LinkedList', 'Vector',
  'Stack', 'Queue', 'Deque', 'ArrayDeque', 'PriorityQueue', 'Set', 'HashSet',
  'LinkedHashSet', 'TreeSet', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap',
  'Comparator', 'Comparable', 'Iterator', 'Iterable', 'Optional', 'Stream',
  'Exception', 'RuntimeException', 'IOException', 'Throwable', 'BigInteger', 'BigDecimal',
];

interface MonarchLanguageConfig {
  keywords: string[];
  directives?: string[];
  types: string[];
  builtinFunctions: string[];
  allowPreprocessor: boolean;
  allowRawStrings: boolean;
  allowTextBlocks: boolean;
  allowAnnotations: boolean;
}

function createCLikeMonarchLanguage(cfg: MonarchLanguageConfig): Record<string, unknown> {
  const stringRules: Array<unknown> = [];
  if (cfg.allowRawStrings) {
    stringRules.push([/R"([A-Za-z0-9_]*)\(/, { token: 'string.quote', next: '@rawstring.$1' }]);
  }
  if (cfg.allowTextBlocks) {
    stringRules.push([/"""/, { token: 'string.quote', next: '@textblock' }]);
  }

  const rootRules: Array<unknown> = [
    { include: '@whitespace' },
  ];

  if (cfg.allowPreprocessor) {
    rootRules.push([/^(\s*#\s*include)(\s*)(<[^>\r\n]+>)/, ['keyword.directive', 'white', 'string.include']]);
    rootRules.push([/^\s*#\s*(?:define|undef|ifdef|ifndef|if|elif|else|endif|pragma|error|include)\b/, 'keyword.directive']);
  }

  if (cfg.allowAnnotations) {
    rootRules.push([/@[a-zA-Z_$][\w$]*/, 'annotation']);
  }

  rootRules.push(
    ...stringRules,
    [/"([^"\\]|\\.)*$/, 'string.invalid'],
    [/"/, { token: 'string.quote', next: '@string' }],
    [/'([^'\\]|\\.)+'/, 'string.char'],
    [/[{}()[\]]/, '@brackets'],
    [
      /[a-zA-Z_$][\w$]*(?=\s*\()/,
      {
        cases: {
          '@keywords': 'keyword',
          '@types': 'type',
          '@default': 'entity.name.function',
        },
      },
    ],
    [
      /[a-zA-Z_$][\w$]*/,
      {
        cases: {
          '@directives': 'keyword.directive',
          '@keywords': 'keyword',
          '@types': 'type',
          '@builtinFunctions': 'support.function',
          '@default': 'identifier',
        },
      },
    ],
    [/0[xX][0-9a-fA-F']+[uUlL]*/, 'number.hex'],
    [/0[bB][01']+[uUlL]*/, 'number.binary'],
    [/\d[\d']*\.\d[\d']*([eE][+-]?\d+)?[fFdDlL]?/, 'number.float'],
    [/\d[\d']*([eE][+-]?\d+)[fFdDlL]?/, 'number.float'],
    [/\d[\d']*[uUlLfFdD]*/, 'number'],
    [/(::|->|>>>|<<=|>>=|<<|>>|&&|\|\||==|!=|<=|>=|\+\+|--|[+\-*/%&|^]=)/, 'operator'],
    [/[+\-*/%=<>!&|^~?:]/, 'operator'],
    [/[;,.]/, 'delimiter'],
  );

  const tokenizer: Record<string, unknown> = {
    root: rootRules,
    whitespace: [
      [/[ \t\r\n]+/, 'white'],
      [/\/\*/, 'comment', '@comment'],
      [/\/\/.*$/, 'comment'],
    ],
    comment: [
      [/[^/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[/*]/, 'comment'],
    ],
    string: [
      [/[^\\"]+/, 'string'],
      [/\\(?:[abfnrtv\\"']|x[0-9a-fA-F]+|[0-7]{1,3}|u[0-9a-fA-F]{4})/, 'string.escape'],
      [/\\./, 'string.escape'],
      [/"/, { token: 'string.quote', next: '@pop' }],
    ],
  };

  if (cfg.allowRawStrings) {
    tokenizer.rawstring = [
      [/\)$S2"/, { token: 'string.quote', next: '@pop' }],
      [/[^)]+/, 'string'],
      [/\)/, 'string'],
    ];
  }

  if (cfg.allowTextBlocks) {
    tokenizer.textblock = [
      [/"""/, { token: 'string.quote', next: '@pop' }],
      [/\\./, 'string.escape'],
      [/[^\\"]+/, 'string'],
      [/"/, 'string'],
    ];
  }

  return {
    defaultToken: '',
    tokenPostfix: '.clike',
    keywords: cfg.keywords,
    directives: cfg.directives ?? [],
    types: cfg.types,
    builtinFunctions: cfg.builtinFunctions,
    brackets: [
      { open: '{', close: '}', token: 'delimiter.curly' },
      { open: '[', close: ']', token: 'delimiter.square' },
      { open: '(', close: ')', token: 'delimiter.parenthesis' },
    ],
    tokenizer,
  };
}

const configuredMonaco = new WeakSet<object>();

export function setupPolyCompileMonaco(monaco: MonacoInstance | null | undefined) {
  if (!monaco || configuredMonaco.has(monaco)) return;
  configuredMonaco.add(monaco);

  monaco.languages?.setMonarchTokensProvider?.(
    'c',
    createCLikeMonarchLanguage({
      keywords: C_KEYWORDS,
      types: C_TYPES,
      builtinFunctions: ['printf', 'scanf', 'fprintf', 'fscanf', 'sprintf', 'malloc', 'calloc', 'realloc', 'free', 'exit'],
      allowPreprocessor: true,
      allowRawStrings: false,
      allowTextBlocks: false,
      allowAnnotations: false,
    })
  );

  monaco.languages?.setMonarchTokensProvider?.(
    'cpp',
    createCLikeMonarchLanguage({
      keywords: CPP_KEYWORDS,
      types: CPP_TYPES,
      builtinFunctions: ['cout', 'cin', 'cerr', 'clog', 'endl', 'wcout', 'wcin', 'printf', 'scanf', 'getline'],
      allowPreprocessor: true,
      allowRawStrings: true,
      allowTextBlocks: false,
      allowAnnotations: false,
    })
  );

  monaco.languages?.setMonarchTokensProvider?.(
    'java',
    createCLikeMonarchLanguage({
      keywords: JAVA_KEYWORDS,
      directives: JAVA_DIRECTIVES,
      types: JAVA_TYPES,
      builtinFunctions: ['println', 'print', 'printf', 'nextInt', 'nextLine', 'nextDouble', 'valueOf', 'parseInt'],
      allowPreprocessor: false,
      allowRawStrings: false,
      allowTextBlocks: true,
      allowAnnotations: true,
    })
  );

  monaco.editor?.defineTheme?.(MONACO_THEME_NAME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'C4BEB5' },
      { token: 'identifier', foreground: 'C4BEB5' },
      { token: 'variable', foreground: 'C4BEB5' },
      { token: 'comment', foreground: '6A9955', fontStyle: 'italic' },
      { token: 'keyword', foreground: '569CD6' },
      { token: 'keyword.control', foreground: 'C586C0' },
      { token: 'keyword.directive', foreground: 'C586C0' },
      { token: 'annotation', foreground: 'D7BA7D' },
      { token: 'type', foreground: '4EC9B0' },
      { token: 'type.identifier', foreground: '4EC9B0' },
      { token: 'entity.name.function', foreground: 'DCDCAA' },
      { token: 'support.function', foreground: 'DCDCAA' },
      { token: 'string', foreground: 'CE9178' },
      { token: 'string.quote', foreground: 'CE9178' },
      { token: 'string.char', foreground: 'CE9178' },
      { token: 'string.include', foreground: 'CE9178' },
      { token: 'string.escape', foreground: 'D7BA7D' },
      { token: 'number', foreground: 'B5CEA8' },
      { token: 'number.float', foreground: 'B5CEA8' },
      { token: 'number.hex', foreground: 'B5CEA8' },
      { token: 'number.binary', foreground: 'B5CEA8' },
      { token: 'operator', foreground: '9E978B' },
      { token: 'delimiter', foreground: '9E978B' },
    ],
    colors: {
      'editor.background': '#1c1a17',
      'editor.foreground': '#C4BEB5',
      'editor.lineHighlightBackground': '#24201c',
      'editor.lineHighlightBorder': '#322c26',
      'editorLineNumber.foreground': '#6d665d',
      'editorLineNumber.activeForeground': '#D49A6A',
      'editorGutter.background': '#1c1a17',
      'editorCursor.foreground': '#D49A6A',
      'editor.selectionBackground': '#453b3199',
      'editor.inactiveSelectionBackground': '#3a322a55',
      'editorIndentGuide.background1': '#2a2520',
      'editorIndentGuide.activeBackground1': '#4a4138',
      'editorBracketMatch.background': '#453b3155',
      'editorBracketMatch.border': '#D49A6A',
      'editorBracketHighlight.foreground1': '#D7B062',
      'editorBracketHighlight.foreground2': '#88AEE0',
      'editorBracketHighlight.foreground3': '#B68BC2',
      'editorBracketHighlight.foreground4': '#D7B062',
      'editorBracketHighlight.foreground5': '#88AEE0',
      'editorBracketHighlight.foreground6': '#B68BC2',
    },
  });
}
