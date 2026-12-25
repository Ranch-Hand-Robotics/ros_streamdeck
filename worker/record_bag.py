"""Separate recorder process: a stdin stop request (or EOF) finalizes the bag."""

import json
import sys

import rosbag2_py

config = json.loads(sys.argv[1])
topics = config.get("topics", [])
if not topics and not config.get("allTopics", False):
    raise ValueError("Select topics or explicitly enable allTopics")
storage = rosbag2_py.StorageOptions(
    uri=config["output"], storage_id=config.get("storageId", "sqlite3")
)
options = rosbag2_py.RecordOptions()
options.all_topics = bool(config.get("allTopics", False))
options.topics = topics
recorder = rosbag2_py.Recorder(storage, options)
recorder.start_spin()
try:
    recorder.record()
    sys.stdin.readline()
finally:
    recorder.stop()
    recorder.stop_spin()
