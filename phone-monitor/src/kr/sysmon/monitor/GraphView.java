package kr.sysmon.monitor;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.view.View;

/** 실시간 라인 그래프 (최근 N초). */
public class GraphView extends View {
    private final float[] data;
    private int count = 0;
    private int head = 0;

    private final String title;
    private final int color;
    private final float min;
    private final float max;
    private final String unit;
    private String valueText = "-";

    private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint gridPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint titlePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint valuePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint axisPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final Path fillPath = new Path();
    private final float d;
    private int lastH = -1;

    public GraphView(Context c, String title, int color, float min, float max, String unit, int capacity) {
        super(c);
        this.title = title;
        this.color = color;
        this.min = min;
        this.max = max;
        this.unit = unit;
        this.data = new float[capacity];
        d = c.getResources().getDisplayMetrics().density;

        linePaint.setColor(color);
        linePaint.setStyle(Paint.Style.STROKE);
        linePaint.setStrokeWidth(2.2f * d);
        linePaint.setStrokeJoin(Paint.Join.ROUND);
        linePaint.setStrokeCap(Paint.Cap.ROUND);

        fillPaint.setStyle(Paint.Style.FILL);

        gridPaint.setColor(0x22FFFFFF);
        gridPaint.setStrokeWidth(1f * d);

        titlePaint.setColor(0xFFB0B8C4);
        titlePaint.setTextSize(13 * d);

        valuePaint.setColor(color);
        valuePaint.setTextSize(15 * d);
        valuePaint.setTypeface(Typeface.DEFAULT_BOLD);
        valuePaint.setTextAlign(Paint.Align.RIGHT);

        axisPaint.setColor(0x66FFFFFF);
        axisPaint.setTextSize(10 * d);

        dotPaint.setColor(color);
    }

    public void push(float v, String text) {
        data[head] = v;
        head = (head + 1) % data.length;
        if (count < data.length) count++;
        valueText = text;
        invalidate();
    }

    @Override
    protected void onMeasure(int w, int h) {
        int width = MeasureSpec.getSize(w);
        setMeasuredDimension(width, (int) (150 * d));
    }

    @Override
    protected void onSizeChanged(int w, int h, int ow, int oh) {
        super.onSizeChanged(w, h, ow, oh);
        lastH = -1;
    }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth();
        float h = getHeight();
        float top = 26 * d;
        float left = 30 * d;
        float bottom = h - 6 * d;
        float right = w - 2 * d;
        RectF r = new RectF(left, top, right, bottom);

        if (lastH != (int) h) {
            fillPaint.setShader(new LinearGradient(0, top, 0, bottom,
                    Color.argb(110, Color.red(color), Color.green(color), Color.blue(color)),
                    Color.argb(0, Color.red(color), Color.green(color), Color.blue(color)),
                    Shader.TileMode.CLAMP));
            lastH = (int) h;
        }

        c.drawText(title, 0, 16 * d, titlePaint);
        c.drawText(valueText, w, 17 * d, valuePaint);

        for (int i = 0; i <= 4; i++) {
            float y = r.top + r.height() * i / 4f;
            c.drawLine(r.left, y, r.right, y, gridPaint);
            float val = max - (max - min) * i / 4f;
            c.drawText(fmtAxis(val), 0, y + 4 * d, axisPaint);
        }

        if (count < 2) return;
        float step = r.width() / (data.length - 1);
        path.reset();
        fillPath.reset();
        int start = (head - count + data.length) % data.length;
        float x0 = r.right - (count - 1) * step;
        float lastX = 0, lastY = 0;
        for (int i = 0; i < count; i++) {
            float v = data[(start + i) % data.length];
            float t = (v - min) / (max - min);
            if (t < 0) t = 0;
            if (t > 1) t = 1;
            float x = x0 + i * step;
            float y = r.bottom - t * r.height();
            if (i == 0) {
                path.moveTo(x, y);
                fillPath.moveTo(x, r.bottom);
                fillPath.lineTo(x, y);
            } else {
                path.lineTo(x, y);
                fillPath.lineTo(x, y);
            }
            lastX = x;
            lastY = y;
        }
        fillPath.lineTo(lastX, r.bottom);
        fillPath.close();
        c.drawPath(fillPath, fillPaint);
        c.drawPath(path, linePaint);
        c.drawCircle(lastX, lastY, 3.5f * d, dotPaint);
    }

    private String fmtAxis(float v) {
        if (Math.abs(v - Math.round(v)) < 0.01f) return Math.round(v) + unit;
        return String.format("%.1f%s", v, unit);
    }
}
