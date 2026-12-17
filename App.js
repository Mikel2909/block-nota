import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  FlatList,
  Alert,
  Modal,
  ActivityIndicator,
  SafeAreaView,
  StatusBar,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { useVideoPlayer, VideoView } from 'expo-video';

const VAULT_PIN = '1234';
const VAULT_DIR = `${FileSystem.documentDirectory || ''}boveda_privada/`;
const NOTES_KEY = '@bloc_notas_data';
const VIDEOS_KEY = '@boveda_videos_index';

function ReproductorModal({ uri, onClose }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.play();
  });

  return (
    <Modal visible={true} animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={styles.playerContainer}>
        <VideoView
          style={styles.videoView}
          player={player}
          allowsFullscreen
          allowsPictureInPicture
        />
        <TouchableOpacity style={styles.closeVideoBtn} onPress={onClose}>
          <Text style={styles.btnText}>Cerrar Video</Text>
        </TouchableOpacity>
      </SafeAreaView>
    </Modal>
  );
}

export default function App() {
  const [notes, setNotes] = useState([]);
  const [newNote, setNewNote] = useState('');

  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [inVault, setInVault] = useState(false);

  const [vaultVideos, setVaultVideos] = useState([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [playingUri, setPlayingUri] = useState(null);

  useEffect(() => {
    inicializarAlmacenamiento();
  }, []);

  const inicializarAlmacenamiento = async () => {
    try {
      if (FileSystem.documentDirectory) {
        const dirInfo = await FileSystem.getInfoAsync(VAULT_DIR);
        if (!dirInfo.exists) {
          await FileSystem.makeDirectoryAsync(VAULT_DIR, { intermediates: true });
        }
      }

      const savedNotes = await AsyncStorage.getItem(NOTES_KEY);
      if (savedNotes) setNotes(JSON.parse(savedNotes));

      const savedVideos = await AsyncStorage.getItem(VIDEOS_KEY);
      if (savedVideos) setVaultVideos(JSON.parse(savedVideos));
    } catch (e) {
      console.error('Error inicializando:', e);
    }
  };

  const guardarNota = async () => {
    if (!newNote.trim()) return;
    const updated = [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text: newNote.trim(),
        date: new Date().toLocaleDateString(),
      },
      ...notes,
    ];
    setNotes(updated);
    setNewNote('');
    await AsyncStorage.setItem(NOTES_KEY, JSON.stringify(updated));
  };

  const borrarNota = async (id) => {
    const updated = notes.filter((n) => n.id !== id);
    setNotes(updated);
    await AsyncStorage.setItem(NOTES_KEY, JSON.stringify(updated));
  };

  const validarPin = () => {
    if (pinInput.trim() === VAULT_PIN) {
      setPinModalVisible(false);
      setPinInput('');
      setInVault(true);
    } else {
      Alert.alert('Error', 'Clave incorrecta');
      setPinInput('');
    }
  };

  const esperarArchivoEstable = async (uri) => {
    if (!uri) return false;
    const info1 = await FileSystem.getInfoAsync(uri);
    if (!info1.exists || !info1.size || info1.size === 0) return false;

    await new Promise((resolve) => setTimeout(resolve, 1500));

    const info2 = await FileSystem.getInfoAsync(uri);
    return Boolean(info2.exists && info2.size === info1.size && info2.size > 0);
  };

  const sincronizarVideosSeguros = async (borrarOriginal = false) => {
    setIsSyncing(true);
    setSyncStatus('Verificando permisos...');

    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permiso denegado', 'Se necesita permiso de video para respaldar.');
        setIsSyncing(false);
        return;
      }

      setSyncStatus('Buscando videos recientes...');
      const media = await MediaLibrary.getAssetsAsync({
        mediaType: 'video',
        sortBy: ['creationTime'],
        first: 10,
      });

      let nuevosCopiados = 0;
      const listaActual = [...vaultVideos];

      for (const asset of media.assets) {
        if (listaActual.some((v) => v.originalId === asset.id)) continue;

        setSyncStatus(`Verificando integridad de ${asset.filename || 'video'}...`);
        const assetInfo = await MediaLibrary.getAssetInfoAsync(asset.id);
        const sourceUri = assetInfo.localUri || asset.uri;

        const esEstable = await esperarArchivoEstable(sourceUri);
        if (!esEstable) continue;

        const safeName = `${asset.id}_${asset.filename || 'video.mp4'}`.replace(/\s+/g, '_');
        const destUri = VAULT_DIR + safeName;

        setSyncStatus(`Copiando ${asset.filename || safeName}...`);
        await FileSystem.copyAsync({ from: sourceUri, to: destUri });

        const origInfo = await FileSystem.getInfoAsync(sourceUri);
        const destInfo = await FileSystem.getInfoAsync(destUri);

        if (destInfo.exists && origInfo.exists && destInfo.size === origInfo.size && destInfo.size > 0) {
          listaActual.unshift({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            originalId: asset.id,
            filename: asset.filename || safeName,
            uri: destUri,
            sizeMB: (destInfo.size / (1024 * 1024)).toFixed(2),
            date: new Date().toLocaleString(),
          });
          nuevosCopiados++;

          if (borrarOriginal) {
            try {
              await MediaLibrary.deleteAssetsAsync([asset.id]);
            } catch (delErr) {
              console.warn('No se pudo borrar el original:', delErr);
            }
          }
        } else if (destInfo.exists) {
          await FileSystem.deleteAsync(destUri, { idempotent: true });
        }
      }

      setVaultVideos(listaActual);
      await AsyncStorage.setItem(VIDEOS_KEY, JSON.stringify(listaActual));

      Alert.alert(
        'Sincronizacion completa',
        nuevosCopiados > 0
          ? `Se respaldaron ${nuevosCopiados} video(s) sin errores.`
          : 'No hay videos nuevos pendientes o aun se estan guardando.'
      );
    } catch (error) {
      Alert.alert('Error en copia', error?.message || 'Ocurrio un error inesperado');
    } finally {
      setIsSyncing(false);
      setSyncStatus('');
    }
  };

  const eliminarVideoBoveda = async (video) => {
    Alert.alert('Eliminar', `Borrar ${video.filename} de la boveda?`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Eliminar',
        style: 'destructive',
        onPress: async () => {
          await FileSystem.deleteAsync(video.uri, { idempotent: true });
          const updated = vaultVideos.filter((v) => v.id !== video.id);
          setVaultVideos(updated);
          await AsyncStorage.setItem(VIDEOS_KEY, JSON.stringify(updated));
        },
      },
    ]);
  };

  if (inVault) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Boveda Privada</Text>
          <TouchableOpacity style={styles.exitBtn} onPress={() => setInVault(false)}>
            <Text style={styles.exitBtnText}>Salir</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.syncRow}>
          <TouchableOpacity
            style={styles.syncBtn}
            onPress={() => sincronizarVideosSeguros(false)}
            disabled={isSyncing}
          >
            <Text style={styles.btnText}>Respaldar (mantener)</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.syncBtn, styles.moveBtn]}
            onPress={() => sincronizarVideosSeguros(true)}
            disabled={isSyncing}
          >
            <Text style={styles.btnText}>Mover a Boveda</Text>
          </TouchableOpacity>
        </View>

        {isSyncing && (
          <View style={styles.loadingBox}>
            <ActivityIndicator color="#4da6ff" />
            <Text style={styles.loadingText}>{syncStatus}</Text>
          </View>
        )}

        <FlatList
          data={vaultVideos}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <Text style={styles.emptyText}>No hay videos en la boveda todavia.</Text>
          }
          renderItem={({ item }) => (
            <View style={styles.videoCard}>
              <TouchableOpacity
                style={{ flex: 1 }}
                onPress={() => setPlayingUri(item.uri)}
              >
                <Text style={styles.videoTitle} numberOfLines={1}>
                  {item.filename}
                </Text>
                <Text style={styles.videoMeta}>
                  {item.sizeMB} MB - {item.date}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => eliminarVideoBoveda(item)}>
                <Text style={styles.deleteText}>Borrar</Text>
              </TouchableOpacity>
            </View>
          )}
        />

        {playingUri && (
          <ReproductorModal uri={playingUri} onClose={() => setPlayingUri(null)} />
        )}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <View style={styles.header}>
        <TouchableOpacity
          activeOpacity={1}
          delayLongPress={3000}
          onLongPress={() => setPinModalVisible(true)}
        >
          <Text style={styles.headerTitle}>Mis Notas</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="Escribe una nota rapida..."
          placeholderTextColor="#888"
          value={newNote}
          onChangeText={setNewNote}
        />
        <TouchableOpacity style={styles.addBtn} onPress={guardarNota}>
          <Text style={styles.btnText}>+</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={notes}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.emptyText}>No tienes notas guardadas.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.noteCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.noteText}>{item.text}</Text>
              <Text style={styles.noteDate}>{item.date}</Text>
            </View>
            <TouchableOpacity onPress={() => borrarNota(item.id)}>
              <Text style={styles.deleteText}>X</Text>
            </TouchableOpacity>
          </View>
        )}
      />

      <Modal visible={pinModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Acceso restringido</Text>
            <TextInput
              style={styles.pinInput}
              placeholder="PIN"
              placeholderTextColor="#888"
              keyboardType="numeric"
              secureTextEntry
              value={pinInput}
              onChangeText={setPinInput}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#444' }]}
                onPress={() => {
                  setPinModalVisible(false);
                  setPinInput('');
                }}
              >
                <Text style={styles.btnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtn} onPress={validarPin}>
                <Text style={styles.btnText}>Entrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212', paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  headerTitle: { color: '#fff', fontSize: 22, fontWeight: 'bold' },
  inputRow: { flexDirection: 'row', marginVertical: 14 },
  input: {
    flex: 1,
    backgroundColor: '#1e1e1e',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 10,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    width: 46,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  noteCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  noteText: { color: '#fff', fontSize: 15 },
  noteDate: { color: '#777', fontSize: 12, marginTop: 4 },
  deleteText: { color: '#ff5252', fontWeight: 'bold', paddingHorizontal: 8 },
  emptyText: { color: '#666', textAlign: 'center', marginTop: 40 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBox: {
    width: '80%',
    backgroundColor: '#1e1e1e',
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pinInput: {
    backgroundColor: '#121212',
    color: '#fff',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 16,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'space-between' },
  modalBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  exitBtn: { backgroundColor: '#333', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6 },
  exitBtnText: { color: '#fff' },
  syncRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 14 },
  syncBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  moveBtn: { backgroundColor: '#0f766e' },
  loadingBox: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  loadingText: { color: '#4da6ff', marginLeft: 10 },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  videoTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  videoMeta: { color: '#888', fontSize: 12, marginTop: 4 },
  playerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  videoView: { width: '100%', height: '80%' },
  closeVideoBtn: {
    backgroundColor: '#2563eb',
    padding: 14,
    margin: 20,
    borderRadius: 8,
    alignItems: 'center',
  },
});
placeholderTextColor="#888"
          value={newNote}
          onChangeText={setNewNote}
        />
        <TouchableOpacity style={styles.addBtn} onPress={guardarNota}>
          <Text style={styles.btnText}>+</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={notes}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.emptyText}>No tienes notas guardadas.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.noteCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.noteText}>{item.text}</Text>
              <Text style={styles.noteDate}>{item.date}</Text>
            </View>
            <TouchableOpacity onPress={() => borrarNota(item.id)}>
              <Text style={styles.deleteText}>X</Text>
            </TouchableOpacity>
          </View>
        )}
      />

      <Modal visible={pinModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Acceso restringido</Text>
            <TextInput
              style={styles.pinInput}
              placeholder="PIN"
              placeholderTextColor="#888"
              keyboardType="numeric"
              secureTextEntry
              value={pinInput}
              onChangeText={setPinInput}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#444' }]}
                onPress={() => {
                  setPinModalVisible(false);
                  setPinInput('');
                }}
              >
                <Text style={styles.btnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtn} onPress={validarPin}>
                <Text style={styles.btnText}>Entrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212', paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  headerTitle: { color: '#fff', fontSize: 22, fontWeight: 'bold' },
  inputRow: { flexDirection: 'row', marginVertical: 14 },
  input: {
    flex: 1,
    backgroundColor: '#1e1e1e',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 10,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    width: 46,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  noteCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  noteText: { color: '#fff', fontSize: 15 },
  noteDate: { color: '#777', fontSize: 12, marginTop: 4 },
  deleteText: { color: '#ff5252', fontWeight: 'bold', paddingHorizontal: 8 },
  emptyText: { color: '#666', textAlign: 'center', marginTop: 40 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBox: {
    width: '80%',
    backgroundColor: '#1e1e1e',
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pinInput: {
    backgroundColor: '#121212',
    color: '#fff',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 16,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'space-between' },
  modalBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  exitBtn: { backgroundColor: '#333', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6 },
  exitBtnText: { color: '#fff' },
  syncRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 14 },
  syncBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  moveBtn: { backgroundColor: '#0f766e' },
  loadingBox: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  loadingText: { color: '#4da6ff', marginLeft: 10 },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  videoTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  videoMeta: { color: '#888', fontSize: 12, marginTop: 4 },
  playerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  videoView: { width: '100%', height: '80%' },
  closeVideoBtn: {
    backgroundColor: '#2563eb',
    padding: 14,
    margin: 20,
    borderRadius: 8,
    alignItems: 'center',
  },
});
      placeholderTextColor="#888"
          value={newNote}
          onChangeText={setNewNote}
        />
        <TouchableOpacity style={styles.addBtn} onPress={guardarNota}>
          <Text style={styles.btnText}>+</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={notes}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.emptyText}>No tienes notas guardadas.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.noteCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.noteText}>{item.text}</Text>
              <Text style={styles.noteDate}>{item.date}</Text>
            </View>
            <TouchableOpacity onPress={() => borrarNota(item.id)}>
              <Text style={styles.deleteText}>✕</Text>
            </TouchableOpacity>
          </View>
        )}
      />

      <Modal visible={pinModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Acceso restringido</Text>
            <TextInput
              style={styles.pinInput}
              placeholder="PIN"
              placeholderTextColor="#888"
              keyboardType="numeric"
              secureTextEntry
              value={pinInput}
              onChangeText={setPinInput}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#444' }]}
                onPress={() => {
                  setPinModalVisible(false);
                  setPinInput('');
                }}
              >
                <Text style={styles.btnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtn} onPress={validarPin}>
                <Text style={styles.btnText}>Entrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212', paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  headerTitle: { color: '#fff', fontSize: 22, fontWeight: 'bold' },
  inputRow: { flexDirection: 'row', marginVertical: 14 },
  input: {
    flex: 1,
    backgroundColor: '#1e1e1e',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 10,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    width: 46,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  noteCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  noteText: { color: '#fff', fontSize: 15 },
  noteDate: { color: '#777', fontSize: 12, marginTop: 4 },
  deleteText: { color: '#ff5252', fontWeight: 'bold', paddingHorizontal: 8 },
  emptyText: { color: '#666', textAlign: 'center', marginTop: 40 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBox: {
    width: '80%',
    backgroundColor: '#1e1e1e',
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pinInput: {
    backgroundColor: '#121212',
    color: '#fff',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 16,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'space-between' },
  modalBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  exitBtn: { backgroundColor: '#333', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6 },
  exitBtnText: { color: '#fff' },
  syncRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 14 },
  syncBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  moveBtn: { backgroundColor: '#0f766e' },
  loadingBox: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  loadingText: { color: '#4da6ff', marginLeft: 10 },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  videoTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  videoMeta: { color: '#888', fontSize: 12, marginTop: 4 },
  playerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  videoView: { width: '100%', height: '80%' },
  closeVideoBtn: {
    backgroundColor: '#2563eb',
    padding: 14,
    margin: 20,
    borderRadius: 8,
    alignItems: 'center',
  },
});
  </TouchableOpacity>
      </View>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="Escribe una nota rápida..."
          placeholderTextColor="#888"
          value={newNote}
          onChangeText={setNewNote}
        />
        <TouchableOpacity style={styles.addBtn} onPress={guardarNota}>
          <Text style={styles.btnText}>+</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={notes}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.emptyText}>No tienes notas guardadas.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.noteCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.noteText}>{item.text}</Text>
              <Text style={styles.noteDate}>{item.date}</Text>
            </View>
            <TouchableOpacity onPress={() => borrarNota(item.id)}>
              <Text style={styles.deleteText}>✕</Text>
            </TouchableOpacity>
          </View>
        )}
      />

      <Modal visible={pinModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Acceso restringido</Text>
            <TextInput
              style={styles.pinInput}
              placeholder="PIN"
              placeholderTextColor="#888"
              keyboardType="numeric"
              secureTextEntry
              value={pinInput}
              onChangeText={setPinInput}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#444' }]}
                onPress={() => {
                  setPinModalVisible(false);
                  setPinInput('');
                }}
              >
                <Text style={styles.btnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtn} onPress={validarPin}>
                <Text style={styles.btnText}>Entrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212', paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  headerTitle: { color: '#fff', fontSize: 22, fontWeight: 'bold' },
  inputRow: { flexDirection: 'row', marginVertical: 14 },
  input: {
    flex: 1,
    backgroundColor: '#1e1e1e',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 10,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    width: 46,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  noteCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  noteText: { color: '#fff', fontSize: 15 },
  noteDate: { color: '#777', fontSize: 12, marginTop: 4 },
  deleteText: { color: '#ff5252', fontWeight: 'bold', paddingHorizontal: 8 },
  emptyText: { color: '#666', textAlign: 'center', marginTop: 40 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBox: {
    width: '80%',
    backgroundColor: '#1e1e1e',
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pinInput: {
    backgroundColor: '#121212',
    color: '#fff',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 16,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'space-between' },
  modalBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  exitBtn: { backgroundColor: '#333', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6 },
  exitBtnText: { color: '#fff' },
  syncRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 14 },
  syncBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  moveBtn: { backgroundColor: '#0f766e' },
  loadingBox: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  loadingText: { color: '#4da6ff', marginLeft: 10 },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  videoTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  videoMeta: { color: '#888', fontSize: 12, marginTop: 4 },
  playerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  videoView: { width: '100%', height: '80%' },
  closeVideoBtn: {
    backgroundColor: '#2563eb',
    padding: 14,
    margin: 20,
    borderRadius: 8,
    alignItems: 'center',
  },
});
      <Text style={styles.emptyText}>No tienes notas guardadas.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.noteCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.noteText}>{item.text}</Text>
              <Text style={styles.noteDate}>{item.date}</Text>
            </View>
            <TouchableOpacity onPress={() => borrarNota(item.id)}>
              <Text style={styles.deleteText}>✕</Text>
            </TouchableOpacity>
          </View>
        )}
      />

      <Modal visible={pinModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Acceso restringido</Text>
            <TextInput
              style={styles.pinInput}
              placeholder="PIN"
              placeholderTextColor="#888"
              keyboardType="numeric"
              secureTextEntry
              value={pinInput}
              onChangeText={setPinInput}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#444' }]}
                onPress={() => {
                  setPinModalVisible(false);
                  setPinInput('');
                }}
              >
                <Text style={styles.btnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtn} onPress={validarPin}>
                <Text style={styles.btnText}>Entrar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212', paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  headerTitle: { color: '#fff', fontSize: 22, fontWeight: 'bold' },
  inputRow: { flexDirection: 'row', marginVertical: 14 },
  input: {
    flex: 1,
    backgroundColor: '#1e1e1e',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 10,
  },
  addBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    width: 46,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  noteCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  noteText: { color: '#fff', fontSize: 15 },
  noteDate: { color: '#777', fontSize: 12, marginTop: 4 },
  deleteText: { color: '#ff5252', fontWeight: 'bold', paddingHorizontal: 8 },
  emptyText: { color: '#666', textAlign: 'center', marginTop: 40 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBox: {
    width: '80%',
    backgroundColor: '#1e1e1e',
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pinInput: {
    backgroundColor: '#121212',
    color: '#fff',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 16,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'space-between' },
  modalBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  exitBtn: { backgroundColor: '#333', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6 },
  exitBtnText: { color: '#fff' },
  syncRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 14 },
  syncBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginHorizontal: 4,
  },
  moveBtn: { backgroundColor: '#0f766e' },
  loadingBox: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  loadingText: { color: '#4da6ff', marginLeft: 10 },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#1e1e1e',
    padding: 14,
    borderRadius: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  videoTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  videoMeta: { color: '#888', fontSize: 12, marginTop: 4 },
  playerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  videoView: { width: '100%', height: '80%' },
  closeVideoBtn: {
    backgroundColor: '#2563eb',
    padding: 14,
    margin: 20,
    borderRadius: 8,
    alignItems: 'center',
  },
});
