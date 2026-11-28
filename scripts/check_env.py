import subprocess
import numpy, scipy, av
print("py-ok", numpy.__version__, scipy.__version__, av.__version__)
import tflite_runtime.interpreter as t
print("tflite-ok")
print(subprocess.run(["ffmpeg", "-version"], capture_output=True, text=True).stdout.splitlines()[0])
