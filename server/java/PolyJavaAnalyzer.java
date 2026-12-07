import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.util.JavacTask;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class PolyJavaAnalyzer {
    private static class TaggedDiag {
        final String stage;
        final Diagnostic<? extends JavaFileObject> diag;

        TaggedDiag(String stage, Diagnostic<? extends JavaFileObject> diag) {
            this.stage = stage;
            this.diag = diag;
        }
    }

    private static String escapeJson(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder(s.length() + 16);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static int countErrors(List<Diagnostic<? extends JavaFileObject>> all, int fromIdx) {
        int errs = 0;
        for (int i = fromIdx; i < all.size(); i++) {
            if (all.get(i).getKind() == Diagnostic.Kind.ERROR) {
                errs++;
            }
        }
        return errs;
    }

    public static void main(String[] args) throws IOException {
        if (args.length < 1) {
            System.out.println("{\"available\":false,\"error\":\"Missing source path\"}");
            return;
        }

        File sourceFile = new File(args[0]);
        String outDir = null;
        boolean doGenerate = false;

        for (int i = 1; i < args.length; i++) {
            if ("--out".equals(args[i]) && i + 1 < args.length) {
                outDir = args[++i];
            } else if ("--generate".equals(args[i])) {
                doGenerate = true;
            }
        }

        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            System.out.println("{\"available\":false,\"error\":\"System JavaCompiler not available\"}");
            return;
        }

        DiagnosticCollector<JavaFileObject> collector = new DiagnosticCollector<>();
        List<TaggedDiag> tagged = new ArrayList<>();
        boolean parseOk = false;
        boolean analyzeOk = false;
        boolean generateOk = false;
        String internalException = null;

        try (StandardJavaFileManager fm = compiler.getStandardFileManager(collector, Locale.ROOT, StandardCharsets.UTF_8)) {
            Iterable<? extends JavaFileObject> units = fm.getJavaFileObjects(sourceFile);
            List<String> options = new ArrayList<>();
            options.add("-encoding");
            options.add("UTF-8");
            options.add("-Xlint:all,-options,-processing");
            if (outDir != null) {
                options.add("-d");
                options.add(outDir);
            }

            JavacTask task = (JavacTask) compiler.getTask(null, fm, collector, options, null, units);

            int idx = 0;
            try {
                Iterable<? extends CompilationUnitTree> parsed = task.parse();
                for (CompilationUnitTree ignored : parsed) {
                    // consume
                }
            } catch (Throwable t) {
                internalException = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
            }

            List<Diagnostic<? extends JavaFileObject>> allDiags = collector.getDiagnostics();
            for (int i = idx; i < allDiags.size(); i++) {
                tagged.add(new TaggedDiag("parse", allDiags.get(i)));
            }
            int parseErrors = countErrors(allDiags, idx);
            parseOk = parseErrors == 0 && internalException == null;
            idx = allDiags.size();

            if (parseOk) {
                try {
                    task.analyze();
                } catch (Throwable t) {
                    internalException = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
                }
                allDiags = collector.getDiagnostics();
                for (int i = idx; i < allDiags.size(); i++) {
                    tagged.add(new TaggedDiag("analyze", allDiags.get(i)));
                }
                int analyzeErrors = countErrors(allDiags, idx);
                analyzeOk = analyzeErrors == 0 && internalException == null;
                idx = allDiags.size();
            }

            if (parseOk && analyzeOk && doGenerate) {
                try {
                    task.generate();
                } catch (Throwable t) {
                    internalException = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
                }
                allDiags = collector.getDiagnostics();
                for (int i = idx; i < allDiags.size(); i++) {
                    tagged.add(new TaggedDiag("generate", allDiags.get(i)));
                }
                int genErrors = countErrors(allDiags, idx);
                generateOk = genErrors == 0 && internalException == null;
            }
        }

        StringBuilder json = new StringBuilder();
        json.append('{');
        json.append("\"available\":true,");
        json.append("\"parseOk\":").append(parseOk).append(',');
        json.append("\"analyzeOk\":").append(analyzeOk).append(',');
        json.append("\"generateOk\":").append(generateOk).append(',');
        json.append("\"internalError\":").append(escapeJson(internalException)).append(',');
        json.append("\"diagnostics\":[");

        for (int i = 0; i < tagged.size(); i++) {
            if (i > 0) json.append(',');
            TaggedDiag td = tagged.get(i);
            Diagnostic<? extends JavaFileObject> d = td.diag;
            long line = d.getLineNumber();
            long col = d.getColumnNumber();
            String kindStr = switch (d.getKind()) {
                case ERROR -> "error";
                case WARNING, MANDATORY_WARNING -> "warning";
                default -> "note";
            };
            String msg = d.getMessage(Locale.ROOT);
            String code = d.getCode();

            json.append('{');
            json.append("\"stage\":").append(escapeJson(td.stage)).append(',');
            json.append("\"kind\":").append(escapeJson(kindStr)).append(',');
            json.append("\"code\":").append(escapeJson(code)).append(',');
            json.append("\"line\":").append(line == Diagnostic.NOPOS || line < 1 ? "null" : line).append(',');
            json.append("\"column\":").append(col == Diagnostic.NOPOS || col < 1 ? "null" : col).append(',');
            json.append("\"message\":").append(escapeJson(msg));
            json.append('}');
        }

        json.append("]}");
        System.out.println(json);
    }
}
