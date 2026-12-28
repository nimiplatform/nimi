package integration

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

type feishuPost struct {
	Title   string `json:"title"`
	Content [][]struct {
		Tag       string  `json:"tag"`
		Text      *string `json:"text"`
		Language  string  `json:"language"`
		UserID    string  `json:"user_id"`
		UserName  string  `json:"user_name"`
		ImageKey  string  `json:"image_key"`
		FileKey   string  `json:"file_key"`
		EmojiType string  `json:"emoji_type"`
	} `json:"content"`
}

// Use the event's content only. content_v2 may contain the same post as Markdown.
func feishuPostSegments(content string, reply nativeSource, mentions map[string]feishuMention) ([]map[string]any, map[int]nativeSource, error) {
	var post feishuPost
	if json.Unmarshal([]byte(content), &post) != nil {
		return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
	}
	if post.Content == nil {
		var localized map[string]json.RawMessage
		if json.Unmarshal([]byte(content), &localized) != nil {
			return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
		}
		body := localized["zh_cn"]
		if body == nil {
			body = localized["en_us"]
		}
		if body == nil || json.Unmarshal(body, &post) != nil || post.Content == nil {
			return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
		}
	}
	segments := []map[string]any{}
	sources := map[int]nativeSource{}
	appendText := func(text string) error {
		if text == "" {
			return nil
		}
		if utf8.RuneCountInString(text) > 32768 {
			return adapterError("INTEGRATION_EVENT_BOUNDS")
		}
		if len(segments) > 0 && segments[len(segments)-1]["kind"] == "text" {
			joined := segments[len(segments)-1]["text"].(string) + text
			if utf8.RuneCountInString(joined) > 32768 {
				return adapterError("INTEGRATION_EVENT_BOUNDS")
			}
			segments[len(segments)-1]["text"] = joined
		} else {
			if len(segments) >= 64 {
				return adapterError("INTEGRATION_EVENT_BOUNDS")
			}
			segments = append(segments, map[string]any{"kind": "text", "text": text})
		}
		return nil
	}
	if post.Title != "" {
		if err := appendText(post.Title + "\n"); err != nil {
			return nil, nil, err
		}
	}
	if len(post.Content) > 64 {
		return nil, nil, adapterError("INTEGRATION_EVENT_BOUNDS")
	}
	items := 0
	unsupported := false
	substantive := strings.TrimSpace(post.Title) != ""
	for rowIndex, row := range post.Content {
		if row == nil {
			return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
		}
		if rowIndex > 0 {
			if err := appendText("\n"); err != nil {
				return nil, nil, err
			}
		}
		for i, item := range row {
			items++
			if items > 64 || len(segments) >= 64 {
				return nil, nil, adapterError("INTEGRATION_EVENT_BOUNDS")
			}
			var text string
			switch item.Tag {
			case "text", "a", "code_block":
				if item.Text == nil {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				text = *item.Text
				substantive = substantive || strings.TrimSpace(text) != ""
				if item.Tag == "code_block" {
					if item.Language != "" && (!validExternalIdentifier(item.Language) || strings.Contains(item.Language, "`")) {
						return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
					}
					text = feishuCodeBlock(item.Language, text)
				}
			case "at":
				if mention, ok := mentions[item.UserID]; ok {
					item.UserID, item.UserName = mention.ID.OpenID, mention.Name
				} else if strings.HasPrefix(item.UserID, "@_user_") {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				if !validExternalIdentifier(item.UserID) || len(item.UserName) > 256 {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				segments = append(segments, map[string]any{"kind": "mention", "id": item.UserID, "displayName": item.UserName})
				substantive = true
				continue
			case "img":
				if !validExternalIdentifier(item.ImageKey) {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				source := reply
				source.MediaKind = "image"
				source.Media = json.RawMessage(schemaJSON(map[string]string{"key": item.ImageKey, "type": "image"}))
				sources[len(segments)] = source
				segments = append(segments, map[string]any{"kind": "image", "mediaRef": "", "fileName": "", "mediaType": "application/octet-stream", "sizeBytes": 0})
				substantive = true
				continue
			case "media":
				if !validExternalIdentifier(item.FileKey) || item.ImageKey != "" && !validExternalIdentifier(item.ImageKey) {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				// Validate the remaining items before ignoring the whole post.
				unsupported = true
				continue
			case "emotion":
				if !validExternalIdentifier(item.EmojiType) {
					return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
				}
				text = "[" + item.EmojiType + "]"
			case "hr":
				text = "---"
			default:
				return nil, nil, adapterError("INTEGRATION_FEISHU_EVENT_INVALID")
			}
			if item.Tag == "hr" || item.Tag == "code_block" {
				if i > 0 {
					text = "\n" + text
				}
				if i+1 < len(row) {
					text += "\n"
				}
			}
			if err := appendText(text); err != nil {
				return nil, nil, err
			}
		}
	}
	if unsupported || !substantive {
		return nil, nil, adapterError("INTEGRATION_FEISHU_MESSAGE_KIND_UNSUPPORTED")
	}
	return segments, sources, nil
}

// Keep pasted Markdown fences inside the code block.
func feishuCodeBlock(language, text string) string {
	width, run := 3, 0
	for _, r := range text {
		if r == '`' {
			run++
			width = max(width, run+1)
		} else {
			run = 0
		}
	}
	fence := strings.Repeat("`", width)
	if !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	return fence + language + "\n" + text + fence
}
