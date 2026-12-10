package modelassetintegrity

import (
	"crypto/rand"
	"fmt"
	"os"
	"strings"
	"sync"
)

const maxPinnedFiles = 128

// FilePins bounds the live file descriptions retained for filesystems which
// cannot export an inode generation. Keeping the file open prevents inode reuse.
// Eviction invalidates the process-only stamp and triggers one fresh verification.
type FilePins struct {
	mu     sync.Mutex
	byPath map[string]filePin
	next   uint64
}

type filePin struct {
	file  *os.File
	info  os.FileInfo
	stamp string
	used  uint64
}

func PersistentStamp(stamp string) string {
	if strings.HasPrefix(stamp, "live:") {
		return ""
	}
	return stamp
}

func (p *FilePins) Observe(path string, info os.FileInfo) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.next++
	if existing, ok := p.byPath[path]; ok {
		if os.SameFile(existing.info, info) {
			existing.used = p.next
			p.byPath[path] = existing
			return existing.stamp, nil
		}
		p.drop(path)
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	pinned, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return "", err
	}
	if !pinned.Mode().IsRegular() || !os.SameFile(info, pinned) {
		_ = f.Close()
		return "", fmt.Errorf("model file changed before pinning")
	}
	if len(p.byPath) >= maxPinnedFiles {
		var oldest string
		var age uint64
		for key, pin := range p.byPath {
			if oldest == "" || pin.used < age {
				oldest, age = key, pin.used
			}
		}
		p.drop(oldest)
	}
	if p.byPath == nil {
		p.byPath = make(map[string]filePin)
	}
	stamp := "live:" + rand.Text()
	p.byPath[path] = filePin{file: f, info: pinned, stamp: stamp, used: p.next}
	return stamp, nil
}
func (p *FilePins) drop(path string) {
	if pin, ok := p.byPath[path]; ok {
		_ = pin.file.Close()
		delete(p.byPath, path)
	}
}
func (p *FilePins) Drop(path string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.drop(path)
}
func (p *FilePins) Clear() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for path := range p.byPath {
		p.drop(path)
	}
}
