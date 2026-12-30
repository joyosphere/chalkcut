"""Personal labels use the printed ChalkCut ArUco family, not the entrance QR."""

STICKER_COUNT = 50


def printed_sticker_detector(cv):
    if not hasattr(getattr(cv, 'aruco', None), 'ArucoDetector'):
        raise RuntimeError('OpenCV with ArUco marker detection is required.')
    family = cv.aruco.getPredefinedDictionary(cv.aruco.DICT_4X4_50)
    return cv.aruco.ArucoDetector(family, cv.aruco.DetectorParameters())


def valid_sticker_ids(ids):
    return (isinstance(ids, list) and len(ids) <= STICKER_COUNT
            and all(type(n) is int and 0 <= n < STICKER_COUNT for n in ids)
            and len(set(ids)) == len(ids))
